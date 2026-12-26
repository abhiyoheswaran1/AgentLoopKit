import path from 'node:path';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { afterEach, describe, expect, test } from 'vitest';
import { makeTempDir, removeTempDir, writeJson } from './helpers.js';
import { detectPackageManager, packageManagerRunCommand } from '../src/core/package-manager.js';
import { detectProjectName, readPackageJson } from '../src/core/project-detection.js';

const execFileAsync = promisify(execFile);
let tempDirs: string[] = [];

describe('package manager detection', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.map(removeTempDir));
    tempDirs = [];
  });

  test('detects pnpm from lockfile', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await writeFile(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9');

    await expect(detectPackageManager(dir)).resolves.toBe('pnpm');
  });

  test('detects bun from bun.lock and bun.lockb', async () => {
    const textLockDir = await makeTempDir();
    const binaryLockDir = await makeTempDir();
    tempDirs.push(textLockDir, binaryLockDir);

    await writeFile(path.join(textLockDir, 'bun.lock'), '{}\n');
    await writeFile(path.join(binaryLockDir, 'bun.lockb'), 'binary-lock');

    await expect(detectPackageManager(textLockDir)).resolves.toBe('bun');
    await expect(detectPackageManager(binaryLockDir)).resolves.toBe('bun');
  });

  test('detects pnpm and bun from monorepo root when run inside a workspace subdirectory', async () => {
    const pnpmRoot = await makeTempDir();
    const pnpmPkg = path.join(pnpmRoot, 'packages', 'web');
    const bunRoot = await makeTempDir();
    const bunPkg = path.join(bunRoot, 'packages', 'web');
    tempDirs.push(pnpmRoot, bunRoot);

    await execFileAsync('git', ['init'], { cwd: pnpmRoot });
    await writeFile(path.join(pnpmRoot, 'pnpm-lock.yaml'), 'lockfileVersion: 9');
    await mkdir(pnpmPkg, { recursive: true });
    await writeJson(path.join(pnpmPkg, 'package.json'), { name: '@mono/web' });

    await execFileAsync('git', ['init'], { cwd: bunRoot });
    await writeFile(path.join(bunRoot, 'bun.lock'), '{}\n');
    await mkdir(bunPkg, { recursive: true });
    await writeJson(path.join(bunPkg, 'package.json'), { name: '@mono/web' });

    await expect(detectPackageManager(pnpmPkg)).resolves.toBe('pnpm');
    await expect(detectPackageManager(bunPkg)).resolves.toBe('bun');
  });

  test('does not escape above the git repository root when detecting package manager', async () => {
    const outerDir = await makeTempDir();
    const repoDir = path.join(outerDir, 'repo');
    const pkgDir = path.join(repoDir, 'packages', 'web');
    tempDirs.push(outerDir);

    await writeFile(path.join(outerDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9');
    await mkdir(pkgDir, { recursive: true });
    await execFileAsync('git', ['init'], { cwd: repoDir });
    await writeJson(path.join(pkgDir, 'package.json'), { name: '@isolated/web' });

    await expect(detectPackageManager(pkgDir)).resolves.toBe('npm');
  });

  test('uses packageManager field before npm fallback', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await writeJson(path.join(dir, 'package.json'), { packageManager: 'bun@1.2.0' });

    await expect(detectPackageManager(dir)).resolves.toBe('bun');
  });

  test('builds script run commands for managers', () => {
    expect(packageManagerRunCommand('pnpm', 'test')).toBe('pnpm run test');
    expect(packageManagerRunCommand('npm', 'test')).toBe('npm run test');
    expect(packageManagerRunCommand('yarn', 'test')).toBe('yarn run test');
    expect(packageManagerRunCommand('bun', 'test')).toBe('bun run test');
  });

  test('falls back safely when package.json is malformed or packageManager is not a string', async () => {
    const malformedDir = await makeTempDir();
    const nonStringDir = await makeTempDir();
    tempDirs.push(malformedDir, nonStringDir);

    await writeFile(path.join(malformedDir, 'package.json'), '{not-valid-json');
    await expect(detectPackageManager(malformedDir)).resolves.toBe('npm');
    await expect(readPackageJson(malformedDir)).resolves.toBeUndefined();
    await expect(detectProjectName(malformedDir)).resolves.toBe(path.basename(malformedDir));

    await writeJson(path.join(nonStringDir, 'package.json'), { packageManager: 12345 });
    await expect(detectPackageManager(nonStringDir)).resolves.toBe('npm');
  });
});
