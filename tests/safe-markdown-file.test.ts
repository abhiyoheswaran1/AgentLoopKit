import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { makeTempDir, removeTempDir } from './helpers.js';

let tempDirs: string[] = [];

describe('readSafeMarkdownFile', () => {
  afterEach(async () => {
    vi.resetModules();
    vi.doUnmock('node:fs/promises');
    await Promise.all(tempDirs.map(removeTempDir));
    tempDirs = [];
  });

  test('reads a regular markdown file and returns metadata', async () => {
    const { readSafeMarkdownFile } = await import('../src/core/safe-markdown-file.js');
    const dir = await makeTempDir();
    tempDirs.push(dir);
    const filePath = path.join(dir, 'report.md');
    await writeFile(filePath, '# Report\nhello\n');

    const result = await readSafeMarkdownFile(filePath, { required: true });

    expect(result).toBeDefined();
    expect(result?.content).toBe('# Report\nhello\n');
    expect(result?.modifiedMs).toBeGreaterThan(0);
    expect(new Date(result!.modifiedAt).getTime()).toBe(Math.floor(result!.modifiedMs));
  });

  test('handles missing files according to required flag', async () => {
    const { readSafeMarkdownFile } = await import('../src/core/safe-markdown-file.js');
    const dir = await makeTempDir();
    tempDirs.push(dir);
    const missingPath = path.join(dir, 'missing.md');

    await expect(readSafeMarkdownFile(missingPath)).resolves.toBeUndefined();
    await expect(
      readSafeMarkdownFile(missingPath, { required: true, codePrefix: 'CUSTOM_REPORT' }),
    ).rejects.toMatchObject({
      code: 'CUSTOM_REPORT_FILE_MISSING',
    });
  });

  test('rejects symlinks and non-regular files according to required flag', async () => {
    const { readSafeMarkdownFile } = await import('../src/core/safe-markdown-file.js');
    const dir = await makeTempDir();
    tempDirs.push(dir);
    const realFile = path.join(dir, 'real.md');
    const symlinkPath = path.join(dir, 'link.md');
    const subDir = path.join(dir, 'dir.md');
    await writeFile(realFile, '# Real\n');
    await symlink(realFile, symlinkPath);
    await mkdir(subDir);

    await expect(readSafeMarkdownFile(symlinkPath)).resolves.toBeUndefined();
    await expect(
      readSafeMarkdownFile(symlinkPath, { required: true, codePrefix: 'VERIFY' }),
    ).rejects.toMatchObject({
      code: 'VERIFY_FILE_UNSAFE',
    });

    await expect(readSafeMarkdownFile(subDir)).resolves.toBeUndefined();
    await expect(
      readSafeMarkdownFile(subDir, { required: true, codePrefix: 'VERIFY' }),
    ).rejects.toMatchObject({
      code: 'VERIFY_FILE_UNSAFE',
    });
  });

  test('rejects FIFOs without blocking', async () => {
    const { readSafeMarkdownFile } = await import('../src/core/safe-markdown-file.js');
    const dir = await makeTempDir();
    tempDirs.push(dir);
    const fifoPath = path.join(dir, 'pipe.md');
    execFileSync('mkfifo', [fifoPath]);

    await expect(readSafeMarkdownFile(fifoPath)).resolves.toBeUndefined();
    await expect(
      readSafeMarkdownFile(fifoPath, { required: true, codePrefix: 'VERIFY' }),
    ).rejects.toMatchObject({
      code: 'VERIFY_FILE_UNSAFE',
    });
  });

  test('rejects oversized files detected before reading', async () => {
    const { readSafeMarkdownFile } = await import('../src/core/safe-markdown-file.js');
    const dir = await makeTempDir();
    tempDirs.push(dir);
    const filePath = path.join(dir, 'big.md');
    await writeFile(filePath, '1234567890');

    await expect(readSafeMarkdownFile(filePath, { maxBytes: 5 })).resolves.toBeUndefined();
    await expect(
      readSafeMarkdownFile(filePath, { required: true, maxBytes: 5, codePrefix: 'VERIFY' }),
    ).rejects.toMatchObject({
      code: 'VERIFY_FILE_TOO_LARGE',
    });
  });

  test('rejects files that grow past maxBytes after stat and closes handle', async () => {
    const closed = vi.fn().mockResolvedValue(undefined);
    const payload = Buffer.from('0123456789abcdef', 'utf8');
    const openSpy = vi.fn().mockImplementation(async () => {
      let offset = 0;
      return {
        stat: async () => ({
          isFile: () => true,
          size: 4,
          mtime: new Date('2026-01-01T00:00:00.000Z'),
          mtimeMs: Date.parse('2026-01-01T00:00:00.000Z'),
        }),
        read: async (buffer: Buffer, position: number, length: number) => {
          const slice = payload.subarray(offset, offset + length);
          slice.copy(buffer, position);
          offset += slice.length;
          return { bytesRead: slice.length, buffer };
        },
        close: closed,
      };
    });

    vi.resetModules();
    vi.doMock('node:fs/promises', async () => {
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      return {
        ...actual,
        open: openSpy,
      };
    });

    const { readSafeMarkdownFile } = await import('../src/core/safe-markdown-file.js');
    const dir = await makeTempDir();
    tempDirs.push(dir);
    const filePath = path.join(dir, 'growing.md');
    await writeFile(filePath, '1234');

    await expect(readSafeMarkdownFile(filePath, { maxBytes: 8 })).resolves.toBeUndefined();
    await expect(
      readSafeMarkdownFile(filePath, { required: true, maxBytes: 8, codePrefix: 'GROW' }),
    ).rejects.toMatchObject({
      code: 'GROW_FILE_TOO_LARGE',
    });

    expect(openSpy).toHaveBeenCalledTimes(2);
    expect(closed).toHaveBeenCalledTimes(2);
    for (const call of openSpy.mock.calls) {
      const { constants } = await import('node:fs');
      expect((call[1] as number) & (constants.O_NOFOLLOW ?? 0)).toBe(constants.O_NOFOLLOW ?? 0);
      expect((call[1] as number) & (constants.O_NONBLOCK ?? 0)).toBe(constants.O_NONBLOCK ?? 0);
    }
  });
});
