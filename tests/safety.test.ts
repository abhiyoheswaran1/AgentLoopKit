import { existsSync } from 'node:fs';
import path from 'node:path';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, test } from 'vitest';
import { makeTempDir, removeTempDir } from './helpers.js';
import { OutputPathError, resolveOutputArtifactPath } from '../src/core/artifact-paths.js';
import {
  isInsidePath,
  normalizeExistingAncestor,
  resolvesInsidePath,
  writeFileIfMissing,
  writeTextFile,
} from '../src/core/file-system.js';
import { detectRiskFileScan, detectRiskFiles } from '../src/core/safety.js';

let tempDirs: string[] = [];

describe('safety scanning', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.map(removeTempDir));
    tempDirs = [];
  });

  test('detects risk file categories without reading env contents', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await mkdir(path.join(dir, 'migrations'));
    await writeFile(path.join(dir, 'migrations', '001.sql'), 'select 1;');
    await writeFile(path.join(dir, '.env'), 'SECRET=value');
    await writeFile(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9');

    const risks = await detectRiskFiles(dir);

    expect(risks.migrations).toContain('migrations/001.sql');
    expect(risks.envFiles).toContain('.env');
    expect(risks.lockfiles).toContain('pnpm-lock.yaml');
  });

  test('ignores AgentLoopKit harness files during risk scanning', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await mkdir(path.join(dir, '.agentloop/policies'), { recursive: true });
    await writeFile(path.join(dir, '.agentloop/policies/security-policy.md'), '# Security');

    const risks = await detectRiskFiles(dir);

    expect(risks.security).toEqual([]);
  });

  test('ignores local evidence ledgers while preserving real source risk files', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await mkdir(path.join(dir, '.agentflight/sessions'), { recursive: true });
    await mkdir(path.join(dir, '.agentflight/evidence/af-auth-review'), { recursive: true });
    await mkdir(path.join(dir, '.agentloop/runs/2026-06-24-auth-security'), { recursive: true });
    await mkdir(path.join(dir, '.agentloop/reports'), { recursive: true });
    await mkdir(path.join(dir, '.agentloop/tasks/archive'), { recursive: true });
    await mkdir(path.join(dir, 'src/auth'), { recursive: true });
    await mkdir(path.join(dir, 'src/security'), { recursive: true });
    await writeFile(path.join(dir, '.agentflight/sessions/af-auth-session.json'), '{}');
    await writeFile(
      path.join(dir, '.agentflight/evidence/af-auth-review/security-output.json'),
      '{}',
    );
    await writeFile(
      path.join(dir, '.agentloop/runs/2026-06-24-auth-security/metadata.json'),
      '{}',
    );
    await writeFile(path.join(dir, '.agentloop/reports/security-auth-report.json'), '{}');
    await writeFile(path.join(dir, '.agentloop/tasks/archive/auth-security-task.json'), '{}');
    await writeFile(path.join(dir, 'src/auth/session.ts'), 'export const session = true;');
    await writeFile(
      path.join(dir, 'src/security/permissions.ts'),
      'export const permissions = true;',
    );

    const risks = await detectRiskFiles(dir);

    expect(risks.auth).toEqual(['src/auth/session.ts']);
    expect(risks.security).toEqual(['src/security/permissions.ts']);
  });

  test('ignores documentation and template markdown when scanning semantic risk categories', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await mkdir(path.join(dir, 'docs'), { recursive: true });
    await mkdir(path.join(dir, 'src/templates/policies'), { recursive: true });
    await writeFile(path.join(dir, 'SECURITY.md'), '# Security policy');
    await writeFile(path.join(dir, 'docs/migration-guide.md'), '# Migration guide');
    await writeFile(path.join(dir, 'src/templates/policies/security-policy.md'), '# Security');

    const risks = await detectRiskFiles(dir);

    expect(risks.migrations).toEqual([]);
    expect(risks.security).toEqual([]);
  });

  test('reports when risk scanning is truncated by entry limits', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(path.join(dir, 'src/auth-session.ts'), 'export const session = true;');
    await writeFile(path.join(dir, 'src/billing.ts'), 'export const billing = true;');
    await writeFile(path.join(dir, 'src/extra.ts'), 'export const extra = true;');

    const scan = await detectRiskFileScan(dir, { maxEntries: 2 });

    expect(scan.truncated).toBe(true);
    expect(scan.inspectedEntries).toBe(2);
  });

  test('rejects dangling symlinks pointing outside the repository and refuses symlink writes', async () => {
    const repoDir = await makeTempDir();
    const outsideDir = await makeTempDir();
    tempDirs.push(repoDir, outsideDir);

    await mkdir(path.join(repoDir, '.agentloop/reports'), { recursive: true });
    const outsideTarget = path.join(outsideDir, 'escaped-report.md');
    const danglingFileLink = path.join(repoDir, '.agentloop/reports/dangling.md');
    await symlink(outsideTarget, danglingFileLink);

    const outsideNestedDir = path.join(outsideDir, 'nonexistent-dir');
    const danglingDirLink = path.join(repoDir, '.agentloop/reports/linked-dir');
    await symlink(outsideNestedDir, danglingDirLink);
    const nestedThroughDanglingDir = path.join(danglingDirLink, 'nested.md');

    const loopA = path.join(repoDir, '.agentloop/reports/loop-a.md');
    const loopB = path.join(repoDir, '.agentloop/reports/loop-b.md');
    await symlink(loopB, loopA);
    await symlink(loopA, loopB);

    expect(resolvesInsidePath(repoDir, danglingFileLink)).toBe(false);
    expect(resolvesInsidePath(repoDir, nestedThroughDanglingDir)).toBe(false);
    expect(resolvesInsidePath(repoDir, loopA)).toBe(false);

    expect(() =>
      resolveOutputArtifactPath({
        cwd: repoDir,
        artifactType: 'report',
        requestedPath: '.agentloop/reports/dangling.md',
        expectedDir: '.agentloop/reports',
        expectedExtension: '.md',
      }),
    ).toThrow(OutputPathError);

    expect(() =>
      resolveOutputArtifactPath({
        cwd: repoDir,
        artifactType: 'report',
        requestedPath: '.agentloop/reports/linked-dir/nested.md',
        expectedDir: '.agentloop/reports',
        expectedExtension: '.md',
      }),
    ).toThrow(OutputPathError);

    expect(() =>
      resolveOutputArtifactPath({
        cwd: repoDir,
        artifactType: 'report',
        requestedPath: '.agentloop/reports/loop-a.md',
        expectedDir: '.agentloop/reports',
        expectedExtension: '.md',
      }),
    ).toThrow(OutputPathError);

    await expect(writeTextFile(danglingFileLink, 'pwned')).rejects.toMatchObject({
      code: 'SYMLINK_WRITE_REFUSED',
    });
    await expect(writeFileIfMissing(danglingFileLink, 'pwned')).rejects.toMatchObject({
      code: 'SYMLINK_WRITE_REFUSED',
    });
    expect(existsSync(outsideTarget)).toBe(false);
  });

  test('writeFileIfMissing creates once, preserves existing files, and refuses live symlinks', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);

    const target = path.join(dir, 'nested', 'state.json');
    const results = await Promise.all([
      writeFileIfMissing(target, '{"writer":1}'),
      writeFileIfMissing(target, '{"writer":2}'),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.filter((created) => !created)).toHaveLength(1);
    const winningContent = await readFile(target, 'utf8');
    expect(['{"writer":1}', '{"writer":2}']).toContain(winningContent);

    await expect(writeFileIfMissing(target, '{"writer":3}')).resolves.toBe(false);
    await expect(readFile(target, 'utf8')).resolves.toBe(winningContent);

    const realTarget = path.join(dir, 'real.txt');
    await writeFile(realTarget, 'original');
    const liveLink = path.join(dir, 'link.txt');
    await symlink(realTarget, liveLink);

    await expect(writeFileIfMissing(liveLink, 'overwritten')).rejects.toMatchObject({
      code: 'SYMLINK_WRITE_REFUSED',
    });
    await expect(readFile(realTarget, 'utf8')).resolves.toBe('original');
  });

  test('writeTextFile replaces content atomically without leftover temp files or following symlinks', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);

    const target = path.join(dir, 'state.json');
    await writeTextFile(target, 'first');
    await expect(readFile(target, 'utf8')).resolves.toBe('first');

    await writeTextFile(target, 'second-updated');
    await expect(readFile(target, 'utf8')).resolves.toBe('second-updated');
    await expect(readdir(dir)).resolves.toEqual(['state.json']);

    const realTarget = path.join(dir, 'outside.txt');
    await writeFile(realTarget, 'intact');
    const linkPath = path.join(dir, 'symlink.txt');
    await symlink(realTarget, linkPath);

    await expect(writeTextFile(linkPath, 'pwned')).rejects.toMatchObject({
      code: 'SYMLINK_WRITE_REFUSED',
    });
    await expect(readFile(realTarget, 'utf8')).resolves.toBe('intact');
    expect((await readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  test('handles double-dot-prefixed filenames and rejects NUL bytes in path containment checks', async () => {
    const repoDir = await makeTempDir();
    tempDirs.push(repoDir);

    expect(isInsidePath('/repo', '/repo/..notes.md')).toBe(true);
    expect(isInsidePath('/repo', '/repo/..dir/file.ts')).toBe(true);
    expect(isInsidePath('/repo', '/repo/..')).toBe(false);
    expect(isInsidePath('/repo', '/repo/../other')).toBe(false);

    expect(resolvesInsidePath(repoDir, path.join(repoDir, '..notes.md'))).toBe(true);
    expect(resolvesInsidePath('/repo', '/repo/..notes.md')).toBe(true);
    expect(resolvesInsidePath('/repo', '/repo/file\0.md')).toBe(false);
    expect(() => normalizeExistingAncestor('/repo/file\0.md')).toThrow(/NUL byte/);
  });
});
