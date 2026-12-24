import { createHash } from 'node:crypto';
import path from 'node:path';
import { execa } from 'execa';

const DEFAULT_REPORTS_DIR = '.agentloop/reports';
const DEFAULT_HANDOFFS_DIR = '.agentloop/handoffs';

// AgentLoopKit's own evidence bookkeeping (run metadata, guard logs, the
// active-task pointer) is written to the working tree as a side effect of
// running verification and reviewer tooling itself, and is never
// user-configurable. Those writes must not retroactively invalidate the
// fingerprint they were computed alongside, so they are excluded via pathspec
// magic before hashing. Real source and task-contract paths (including
// .agentloop/harness and .agentloop/policies) are left in scope.
//
// reportsDir/handoffsDir are NOT included here: they are configurable
// (config.paths.reportsDir / config.paths.handoffsDir) and must be threaded
// in per-call so the exclusion matches wherever the caller's config actually
// writes them (see buildExclusionPathspec).
const FIXED_EVIDENCE_PATHSPEC_EXCLUSIONS = [
  ':(exclude).agentloop/runs',
  ':(exclude).agentloop/guard',
  ':(exclude).agentloop/state.json',
];

async function runGit(args: string[], cwd: string): Promise<string> {
  const result = await execa('git', args, { cwd, reject: false });
  return result.exitCode === 0 ? result.stdout : '';
}

function normalizeEvidenceDir(dir: string): string {
  const posix = dir.split(path.sep).join('/');
  return posix.replace(/\/+$/, '');
}

// A configured reportsDir/handoffsDir that normalizes to "nothing" or to the
// repo root itself (e.g. ".", "./", "/", "") must never become a pathspec
// exclusion: ":(exclude)." (or equivalent) excludes the ENTIRE repo from the
// diff/status commands below, collapsing the fingerprint to a constant value
// regardless of real changes — a permanent false-fresh. Skipping the
// exclusion in that case merely means the (misconfigured) dir stays IN scope
// for hashing, which only makes the fingerprint over-eager to go stale —
// the safe direction, never false-fresh.
function isRepoRootLikeDir(normalizedDir: string): boolean {
  if (!normalizedDir) return true;
  if (normalizedDir === '.') return true;
  if (path.posix.normalize(normalizedDir) === '.') return true;
  if (path.posix.isAbsolute(normalizedDir) && path.posix.normalize(normalizedDir) === '/') return true;
  return false;
}

// IMPORTANT: this exclusion set is a DELIBERATE, NARROW subset of
// AgentLoopKit-owned paths — not "everything the evidence classifier
// recognizes". Do NOT derive it from isAgentLoopEvidenceFile /
// agentLoopEvidenceGroup (see agentloop-evidence.ts): that classifier also
// covers .agentloop/tasks/*.md (task contracts) and .agentflight/* (inputs),
// which MUST stay fingerprinted so that editing acceptance criteria or
// changing an input after verify correctly re-stales the verification.
// Sharing the classifier here would open a false-fresh trust hole. Only the
// reports/handoffs/runs/guard/state-pointer paths below — pure write-side
// effects of the verify/reviewer tooling itself — belong in this list.
function buildExclusionPathspec(options: { reportsDir?: string; handoffsDir?: string }): string[] {
  const reportsDir = normalizeEvidenceDir(options.reportsDir ?? DEFAULT_REPORTS_DIR);
  const handoffsDir = normalizeEvidenceDir(options.handoffsDir ?? DEFAULT_HANDOFFS_DIR);
  const configuredExclusions = [reportsDir, handoffsDir]
    .filter((dir) => !isRepoRootLikeDir(dir))
    .map((dir) => `:(exclude)${dir}`);
  return [...configuredExclusions, ...FIXED_EVIDENCE_PATHSPEC_EXCLUSIONS];
}

async function hasGitHead(cwd: string): Promise<boolean> {
  const result = await execa('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
    cwd,
    reject: false,
  });
  return result.exitCode === 0;
}

async function resolveGitTopLevel(cwd: string): Promise<string> {
  const topLevel = (await runGit(['rev-parse', '--show-toplevel'], cwd)).trim();
  return topLevel || cwd;
}

function parsePorcelainZ(output: string): Array<{ status: string; path: string }> {
  const entries: Array<{ status: string; path: string }> = [];
  const parts = output.split('\0');
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i];
    if (!entry || entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const filePath = entry.slice(3);
    entries.push({ status, path: filePath });
    if (status[0] === 'R' || status[0] === 'C' || status[1] === 'R' || status[1] === 'C') {
      i += 1;
    }
  }
  return entries;
}

async function computeContentHashes(
  cwd: string,
  filePaths: string[],
): Promise<Array<{ filePath: string; hash: string }>> {
  const results: Array<{ filePath: string; hash: string }> = [];
  const batchSize = 8;
  for (let i = 0; i < filePaths.length; i += batchSize) {
    const batch = filePaths.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map(async (filePath) => ({
        filePath,
        hash: (await computeFileContentHash({ cwd, filePath })) ?? '',
      })),
    );
    results.push(...batchResults);
  }
  return results;
}

// Deterministic content fingerprint of the working-tree state that verification
// ran against: tracked changes vs HEAD plus path-level dirty/untracked status
// and content hashes for untracked files (and staged/untracked files on unborn
// HEAD), excluding AgentLoopKit's own evidence bookkeeping paths (see above).
// reportsDir/handoffsDir default to AgentLoopKit's stock paths, but callers
// with a configured (non-default) reportsDir/handoffsDir MUST pass them —
// and the record site and check site MUST pass the identical values for a
// given repo, or the fingerprint they compare against each other will diverge
// and every verification will look stale with zero source edits.
// Outside a git repo both commands yield '' → a stable sentinel hash. Never throws.
export async function computeVerifiedStateFingerprint(options: {
  cwd: string;
  reportsDir?: string;
  handoffsDir?: string;
}): Promise<string> {
  const pathspecArgs = ['--', '.', ...buildExclusionPathspec(options)];
  const [headExists, status, gitTopLevel] = await Promise.all([
    hasGitHead(options.cwd),
    runGit(
      ['status', '--porcelain', '--untracked-files=all', '-z', ...pathspecArgs],
      options.cwd,
    ),
    resolveGitTopLevel(options.cwd),
  ]);
  const entries = parsePorcelainZ(status);
  const pathsToHash = [
    ...new Set(
      entries
        .filter((entry) => !headExists || entry.status === '??')
        .map((entry) => entry.path),
    ),
  ].sort();

  const hasher = createHash('sha256');
  if (headExists) {
    const [diff, fileHashes] = await Promise.all([
      runGit(['diff', 'HEAD', ...pathspecArgs], options.cwd),
      computeContentHashes(gitTopLevel, pathsToHash),
    ]);
    hasher.update(`diff\0${diff}\0status\0${status}`);
    for (const { filePath, hash } of fileHashes) {
      hasher.update(`\0untracked\0${filePath}\0${hash}`);
    }
  } else {
    const [cachedDiff, workingDiff, fileHashes] = await Promise.all([
      runGit(['diff', '--cached', ...pathspecArgs], options.cwd),
      runGit(['diff', ...pathspecArgs], options.cwd),
      computeContentHashes(gitTopLevel, pathsToHash),
    ]);
    hasher.update(`unborn\0cached\0${cachedDiff}\0working\0${workingDiff}\0status\0${status}`);
    for (const { filePath, hash } of fileHashes) {
      hasher.update(`\0file\0${filePath}\0${hash}`);
    }
  }

  return hasher.digest('hex');
}

// Content-addressed hash of a single file, used to record what a run actually
// touched (independent of path-presence). Backed by `git hash-object`, which
// computes the git blob hash without requiring the file to be tracked or
// staged. Returns undefined (never throws) for a missing/deleted file or any
// git failure, so callers can treat an unhashable file as "no hash recorded"
// rather than crash the run write path.
export async function computeFileContentHash(options: {
  cwd: string;
  filePath: string;
}): Promise<string | undefined> {
  const result = await execa('git', ['hash-object', '--', options.filePath], {
    cwd: options.cwd,
    reject: false,
  });
  const hash = result.stdout.trim();
  return result.exitCode === 0 && /^[a-f0-9]{40}$/.test(hash) ? hash : undefined;
}
