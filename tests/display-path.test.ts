import path from 'node:path';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, test } from 'vitest';
import { toSafeDisplayPath } from '../src/core/display-path.js';
import { makeTempDir, removeTempDir } from './helpers.js';

let tempDirs: string[] = [];

describe('toSafeDisplayPath', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.map(removeTempDir));
    tempDirs = [];
  });

  test('clamps external .agentloop traversal paths to basename', async () => {
    const repoDir = await makeTempDir();
    tempDirs.push(repoDir);

    expect(toSafeDisplayPath(repoDir, '/other/.agentloop/../../etc/passwd')).toBe('passwd');
    expect(toSafeDisplayPath(repoDir, '/other/.agentloop/reports/foreign.md')).toBe('foreign.md');
  });

  test('clamps relative traversal paths escaping cwd to basename', async () => {
    const repoDir = await makeTempDir();
    tempDirs.push(repoDir);

    expect(toSafeDisplayPath(repoDir, 'src/../../outside/secret.txt')).toBe('secret.txt');
    expect(toSafeDisplayPath(repoDir, '../outside.txt')).toBe('outside.txt');
  });

  test('preserves valid repo-relative paths starting with double dots', async () => {
    const repoDir = await makeTempDir();
    tempDirs.push(repoDir);

    expect(toSafeDisplayPath(repoDir, '..dir/file.ts')).toBe('..dir/file.ts');
    expect(toSafeDisplayPath(repoDir, path.join(repoDir, '..notes.md'))).toBe('..notes.md');
  });

  test('preserves directory prefixes across symlinked cwd and realpath targets', async () => {
    const baseDir = await makeTempDir();
    tempDirs.push(baseDir);

    const realRepo = path.join(baseDir, 'real-repo');
    const symlinkRepo = path.join(baseDir, 'link-repo');
    await mkdir(path.join(realRepo, '.agentloop/reports'), { recursive: true });
    await mkdir(path.join(realRepo, 'src'), { recursive: true });
    await writeFile(path.join(realRepo, '.agentloop/reports/verify.md'), '# Verify\n');
    await writeFile(path.join(realRepo, 'src/index.ts'), 'export {};\n');
    await symlink(realRepo, symlinkRepo);

    const canonicalRepo = await realpath(realRepo);
    expect(
      toSafeDisplayPath(symlinkRepo, path.join(canonicalRepo, '.agentloop/reports/verify.md')),
    ).toBe('.agentloop/reports/verify.md');
    expect(toSafeDisplayPath(canonicalRepo, path.join(symlinkRepo, 'src/index.ts'))).toBe(
      'src/index.ts',
    );
  });

  test('clamps symlinks escaping cwd and paths containing NUL bytes to basename', async () => {
    const repoDir = await makeTempDir();
    const outsideDir = await makeTempDir();
    tempDirs.push(repoDir, outsideDir);

    const outsideFile = path.join(outsideDir, 'secret.txt');
    await writeFile(outsideFile, 'secret');
    const insideLink = path.join(repoDir, 'escaped.txt');
    await symlink(outsideFile, insideLink);

    expect(toSafeDisplayPath(repoDir, insideLink)).toBe('escaped.txt');
    expect(toSafeDisplayPath(repoDir, path.join(repoDir, 'bad\0name.txt'))).toBe('bad\0name.txt');
  });
});
