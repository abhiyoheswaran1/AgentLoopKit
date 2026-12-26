import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { access, lstat, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AgentLoopError } from './errors.js';

const MAX_SYMLINK_HOPS = 40;

export async function pathExists(filePath: string) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function readTextIfExists(filePath: string) {
  if (!(await pathExists(filePath))) return '';
  return readFile(filePath, 'utf8');
}

export type SafeTextFileReadResult =
  | { status: 'missing' }
  | { status: 'ok'; content: string }
  | { status: 'unsafe' | 'too-large' | 'unreadable'; error?: unknown };

export async function readSafeTextFile(
  filePath: string,
  options: { maxBytes?: number } = {},
): Promise<SafeTextFileReadResult> {
  let metadata;
  try {
    metadata = await lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { status: 'missing' };
    return { status: 'unreadable', error };
  }
  if (!metadata.isFile()) return { status: 'unsafe' };
  if (options.maxBytes !== undefined && metadata.size > options.maxBytes) {
    return { status: 'too-large' };
  }
  try {
    return { status: 'ok', content: await readFile(filePath, 'utf8') };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { status: 'missing' };
    return { status: 'unreadable', error };
  }
}

export async function assertNotSymbolicLink(filePath: string) {
  const entryStat = await lstat(filePath).catch(() => undefined);
  if (entryStat?.isSymbolicLink()) {
    throw new AgentLoopError(
      `Refusing to write through symbolic link: ${filePath}`,
      'SYMLINK_WRITE_REFUSED',
    );
  }
}

export async function writeFileIfMissing(filePath: string, content: string) {
  await assertNotSymbolicLink(filePath);
  if (await pathExists(filePath)) return false;
  await mkdir(path.dirname(filePath), { recursive: true });
  await assertNotSymbolicLink(filePath);
  await writeFile(filePath, content);
  return true;
}

export async function writeTextFile(filePath: string, content: string) {
  await assertNotSymbolicLink(filePath);
  await mkdir(path.dirname(filePath), { recursive: true });
  await assertNotSymbolicLink(filePath);
  await writeFile(filePath, content);
}

export function isInsidePath(parent: string, child: string) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function resolvesInsidePath(parent: string, child: string) {
  try {
    return isInsidePath(
      normalizeExistingAncestor(path.resolve(parent)),
      normalizeExistingAncestor(path.resolve(child)),
    );
  } catch {
    return false;
  }
}

function lstatOrUndefined(filePath: string) {
  try {
    return lstatSync(filePath);
  } catch {
    return undefined;
  }
}

function normalizeExistingAncestorWithHops(filePath: string, remainingHops: number): string {
  if (remainingHops < 0) {
    throw new AgentLoopError(
      `Too many levels of symbolic links while resolving path: ${filePath}`,
      'SYMLINK_LOOP',
    );
  }

  let current = path.resolve(filePath);
  const missingSegments: string[] = [];

  while (true) {
    const entryStat = lstatOrUndefined(current);
    if (entryStat) {
      if (entryStat.isSymbolicLink()) {
        const target = readlinkSync(current);
        const parentDir = path.dirname(current);
        let resolvedParent: string;
        try {
          resolvedParent = realpathSync.native(parentDir);
        } catch {
          resolvedParent = parentDir;
        }
        const resolvedTarget = path.resolve(resolvedParent, target);
        const nextPath = missingSegments.length
          ? path.join(resolvedTarget, ...missingSegments)
          : resolvedTarget;
        return normalizeExistingAncestorWithHops(nextPath, remainingHops - 1);
      }

      try {
        return path.join(realpathSync.native(current), ...missingSegments);
      } catch {
        return path.join(current, ...missingSegments);
      }
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return path.join(current, ...missingSegments);
    }
    missingSegments.unshift(path.basename(current));
    current = parent;
  }
}

export function normalizeExistingAncestor(filePath: string) {
  return normalizeExistingAncestorWithHops(filePath, MAX_SYMLINK_HOPS);
}

export async function listFilesRecursive(
  root: string,
  options: { ignore?: string[]; maxDepth?: number; maxEntries?: number } = {},
) {
  return (await listFilesRecursiveDetailed(root, options)).files;
}

export async function listFilesRecursiveDetailed(
  root: string,
  options: { ignore?: string[]; maxDepth?: number; maxEntries?: number } = {},
) {
  const ignore = new Set(
    options.ignore ?? ['.git', '.agentloop', 'node_modules', 'dist', 'coverage'],
  );
  const files: string[] = [];
  let inspectedEntries = 0;
  let truncated = false;

  async function walk(current: string, depth: number) {
    if (!(await pathExists(current))) return;
    if (options.maxEntries !== undefined && inspectedEntries >= options.maxEntries) {
      truncated = true;
      return;
    }
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (options.maxEntries !== undefined && inspectedEntries >= options.maxEntries) {
        truncated = true;
        break;
      }
      inspectedEntries += 1;
      if (ignore.has(entry.name)) continue;
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (options.maxDepth === undefined || depth < options.maxDepth) {
          await walk(absolute, depth + 1);
        }
      } else if (entry.isFile()) {
        files.push(absolute);
      }
    }
  }

  const rootStat = await stat(root).catch(() => undefined);
  if (!rootStat?.isDirectory()) return { files, inspectedEntries, truncated };
  await walk(root, 0);
  return { files, inspectedEntries, truncated };
}
