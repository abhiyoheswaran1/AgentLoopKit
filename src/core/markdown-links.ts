import path from 'node:path';
import { readdir, readFile, stat } from 'node:fs/promises';
import { advanceFenceState, type OpenFence } from './criteria-coverage.js';
import { pathExists, resolvesInsidePath } from './file-system.js';

export type MarkdownLinkIssue = {
  filePath: string;
  linkText: string;
  target: string;
  resolvedPath: string;
  reason: 'missing target' | 'outside root' | 'unsafe scheme';
};

export type MarkdownLinkCheckResult = {
  ok: boolean;
  files: string[];
  issues: MarkdownLinkIssue[];
};

const IGNORED_DIRECTORIES = new Set([
  '.git',
  '.next',
  '.turbo',
  '.vercel',
  'coverage',
  'dist',
  'node_modules',
]);

const MARKDOWN_EXTENSIONS = new Set(['.md', '.mdx']);
const LINK_PATTERN = /!?\[([^\]\n]+)\]\((<[^>\n]*>[^)\n]*|(?:[^()\n]|\([^()\n]*\))+)\)/g;
const UNSAFE_SCHEMES = new Set(['javascript:', 'vbscript:', 'data:']);

export async function findMarkdownFiles(rootDir: string): Promise<string[]> {
  const files: string[] = [];

  async function walk(currentDir: string) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(entry.name)) {
          await walk(entryPath);
        }
        continue;
      }

      if (entry.isFile() && MARKDOWN_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        files.push(entryPath);
      }
    }
  }

  await walk(rootDir);
  return files.sort();
}

export async function checkMarkdownLinks(options: {
  rootDir: string;
  files?: string[];
}): Promise<MarkdownLinkCheckResult> {
  const rootDir = path.resolve(options.rootDir);
  const files = options.files ?? (await findMarkdownFiles(rootDir));
  const issues: MarkdownLinkIssue[] = [];

  for (const filePath of files) {
    const content = stripFencedCodeBlocks(await readFile(filePath, 'utf8'));
    for (const link of extractLinks(content)) {
      const scheme = extractScheme(link.target);
      if (scheme && UNSAFE_SCHEMES.has(scheme)) {
        issues.push({
          filePath,
          linkText: link.text,
          target: link.target,
          resolvedPath: '',
          reason: 'unsafe scheme',
        });
        continue;
      }
      if (shouldIgnoreTarget(link.target, scheme)) continue;

      const targetPath = resolveTargetPath(filePath, link.target);
      const relativeFromRoot = path.relative(rootDir, targetPath);
      if (
        relativeFromRoot.startsWith('..') ||
        path.isAbsolute(relativeFromRoot) ||
        !resolvesInsidePath(rootDir, targetPath)
      ) {
        issues.push({
          filePath,
          linkText: link.text,
          target: link.target,
          resolvedPath: targetPath,
          reason: 'outside root',
        });
        continue;
      }

      if (!(await targetExists(targetPath))) {
        issues.push({
          filePath,
          linkText: link.text,
          target: link.target,
          resolvedPath: targetPath,
          reason: 'missing target',
        });
      }
    }
  }

  return { ok: issues.length === 0, files, issues };
}

function stripFencedCodeBlocks(content: string): string {
  const lines = content.split('\n');
  let openFence: OpenFence | undefined;
  const output: string[] = [];

  for (const line of lines) {
    const next = advanceFenceState(line, openFence);
    openFence = next.openFence;
    output.push(next.skip ? '' : line);
  }

  return output.join('\n');
}

function extractLinks(content: string): Array<{ text: string; target: string }> {
  const links: Array<{ text: string; target: string }> = [];
  for (const match of content.matchAll(LINK_PATTERN)) {
    const text = match[1].trim();
    const target = normalizeTarget(match[2]);
    if (target) links.push({ text, target });
  }
  return links;
}

function stripTrailingTitle(rawTarget: string): string {
  return rawTarget.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').trim();
}

function normalizeTarget(rawTarget: string): string {
  const trimmed = rawTarget.trim();
  if (trimmed.startsWith('<')) {
    const closingIndex = trimmed.indexOf('>');
    if (closingIndex !== -1) {
      return trimmed.slice(1, closingIndex).trim();
    }
  }
  const withoutTitle = stripTrailingTitle(trimmed);
  const candidateScheme = extractScheme(withoutTitle);
  if (candidateScheme && UNSAFE_SCHEMES.has(candidateScheme)) {
    return withoutTitle;
  }
  return (trimmed.split(/\s+/)[0] ?? '').trim();
}

function extractScheme(target: string): string | undefined {
  let sanitized = '';
  for (let i = 0; i < target.length; i += 1) {
    const code = target.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) continue;
    sanitized += target[i];
  }
  const match = sanitized
    .replace(/\s+/g, '')
    .toLowerCase()
    .match(/^([a-z][a-z0-9+.-]*:)/);
  return match?.[1];
}

function shouldIgnoreTarget(target: string, scheme?: string): boolean {
  if (target.startsWith('#') || target.startsWith('//')) return true;
  if (!scheme) return false;
  return !UNSAFE_SCHEMES.has(scheme);
}

function resolveTargetPath(filePath: string, target: string): string {
  const withoutAnchor = target.split('#')[0] ?? target;
  const withoutQuery = withoutAnchor.split('?')[0] ?? withoutAnchor;
  return path.resolve(path.dirname(filePath), decodeTargetPath(withoutQuery));
}

function decodeTargetPath(targetPath: string): string {
  try {
    return decodeURIComponent(targetPath);
  } catch {
    return targetPath;
  }
}

async function targetExists(targetPath: string): Promise<boolean> {
  if (!(await pathExists(targetPath))) return false;
  const targetStats = await stat(targetPath);
  return targetStats.isFile() || targetStats.isDirectory();
}
