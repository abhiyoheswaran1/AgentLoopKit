import path from 'node:path';
import { readFile, realpath } from 'node:fs/promises';
import { execa } from 'execa';
import { AgentLoopConfig } from './config.js';
import { resolveUniqueOutputArtifactPath } from './artifacts.js';
import { formatTimestamp } from './dates.js';
import { getGitBranch, getGitCommit, getGitStatus } from './git.js';
import { computeVerifiedStateFingerprint } from './verified-state.js';
import { isInsidePath, normalizeExistingAncestor, writeTextFile } from './file-system.js';
import { fencedCodeBlock, inlineCode } from './markdown-format.js';
import { redactLocalRoots } from './redaction.js';
import { findSectionBodyEnd, isFenceDelimiterLine } from './task-contract.js';

export type VerificationCommandKey =
  | 'test'
  | 'lint'
  | 'typecheck'
  | 'build'
  | 'custom'
  | 'task'
  | 'post-verification';

export type VerificationCommandResult = {
  key: VerificationCommandKey;
  command: string;
  exitCode: number;
  passed: boolean;
  output: string;
  timedOut?: boolean;
};

export type SkippedDuplicateCommand = {
  command: string;
  originalKey: VerificationCommandKey;
  duplicateKey: VerificationCommandKey;
};

export type VerificationCiContext = {
  provider: 'github-actions' | 'gitlab-ci' | 'buildkite' | 'generic-ci';
  providerName: string;
  workflow?: string;
  event?: string;
  ref?: string;
  commit?: string;
  runUrl?: string;
  runAttempt?: string;
};

export type VerificationProgressEvent =
  | {
      event: 'start';
      index: number;
      total: number;
      key: VerificationCommandKey;
      command: string;
    }
  | {
      event: 'finish';
      index: number;
      total: number;
      key: VerificationCommandKey;
      command: string;
      status: 'pass' | 'fail' | 'timeout';
      exitCode: number;
      durationMs: number;
      timedOut?: boolean;
    };

export type VerificationOptions = {
  cwd: string;
  config: AgentLoopConfig;
  reportTimestamp?: string;
  nowIso?: string;
  env?: NodeJS.ProcessEnv;
  taskPath?: string;
  taskCommands?: boolean;
  postVerificationGates?: boolean;
  skip?: Partial<Record<'test' | 'lint' | 'typecheck' | 'build', boolean>>;
  customCommands?: string[];
  timeoutMs?: number;
  onProgress?: (event: VerificationProgressEvent) => void;
  redactPaths?: boolean;
};

export type VerificationResult = {
  overallStatus: 'pass' | 'fail' | 'not-run';
  commands: VerificationCommandResult[];
  notRun: string[];
  taskCommands: {
    requested: boolean;
    foundCount: number;
    commands: string[];
  };
  postVerificationGates: {
    requested: boolean;
    foundCount: number;
    commands: string[];
    results: VerificationCommandResult[];
  };
  skippedDuplicateCommands: SkippedDuplicateCommand[];
  ciContext?: VerificationCiContext;
  markdown: string;
  reportPath: string;
};

const VERIFY_OUTPUT_EXCERPT_LIMIT = 5000;

function excerpt(output: string, limit = VERIFY_OUTPUT_EXCERPT_LIMIT) {
  if (output.length <= limit) return output;
  const headLimit = Math.ceil(limit / 2);
  const tailLimit = Math.floor(limit / 2);
  return `${output.slice(0, headLimit)}

[output truncated: showing first ${headLimit} and last ${tailLimit} characters of ${
    output.length
  } total]

${output.slice(-tailLimit)}`;
}

function failureSnippet(output: string, maxLines = 12, maxChars = 2000) {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim());
  const tail = lines.slice(-maxLines).join('\n') || '(no output)';
  if (tail.length <= maxChars) return tail;
  return `${tail.slice(0, maxChars)}
[failure summary truncated]`;
}

function renderFailureSummary(
  results: VerificationCommandResult[],
  redactValue: (value: string) => string = (value) => value,
) {
  const failures = results.filter((result) => !result.passed);
  if (!failures.length) return '';

  return `## Failure Summary
${failures
  .map(
    (result) => `### ${result.key}: ${inlineCode(redactValue(result.command))}

- Exit code: ${result.exitCode}

${fencedCodeBlock('text', failureSnippet(result.output))}`,
  )
  .join('\n\n')}

`;
}

function isTimeoutError(error: unknown) {
  return Boolean(
    error &&
    typeof error === 'object' &&
    'timedOut' in error &&
    (error as { timedOut?: unknown }).timedOut === true,
  );
}

async function runVerificationCommand(options: {
  key: VerificationCommandKey;
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
}): Promise<VerificationCommandResult> {
  try {
    const result = await execa(options.command, {
      cwd: options.cwd,
      shell: true,
      all: true,
      reject: false,
      env: { ...options.env, FORCE_COLOR: '0' },
      ...(options.timeoutMs ? { timeout: options.timeoutMs } : {}),
    });
    const timedOut = 'timedOut' in result && (result as { timedOut?: unknown }).timedOut === true;
    const output = result.all ?? result.stdout ?? result.stderr ?? '';
    return {
      key: options.key,
      command: options.command,
      exitCode: result.exitCode ?? (timedOut ? 1 : 1),
      passed: result.exitCode === 0 && !timedOut,
      output: timedOut
        ? `${output}${output ? '\n' : ''}Command timed out after ${options.timeoutMs}ms.`
        : output,
      ...(timedOut ? { timedOut: true } : {}),
    };
  } catch (error) {
    if (!isTimeoutError(error)) throw error;
    const output =
      error && typeof error === 'object' && 'all' in error && typeof error.all === 'string'
        ? error.all
        : '';
    return {
      key: options.key,
      command: options.command,
      exitCode: 1,
      passed: false,
      output: `${output}${output ? '\n' : ''}Command timed out after ${options.timeoutMs}ms.`,
      timedOut: true,
    };
  }
}

function isEmptySectionCommand(command: string, emptyMessage: string | RegExp) {
  return typeof emptyMessage === 'string' ? command === emptyMessage : emptyMessage.test(command);
}

function parseTaskSectionCommands(
  markdown: string,
  sectionName: string,
  emptyMessage: string | RegExp,
) {
  const lines = markdown.split(/\r?\n/);
  const targetHeading = `## ${sectionName}`;
  let inFence = false;
  let headingIndex = -1;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (isFenceDelimiterLine(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && line.trim().replace(/\s+/g, ' ') === targetHeading) {
      headingIndex = index;
      break;
    }
  }

  if (headingIndex === -1) return [];

  const bodyEnd = findSectionBodyEnd(lines, headingIndex + 1);
  const commands: string[] = [];
  let inBodyFence = false;

  for (let index = headingIndex + 1; index < bodyEnd; index += 1) {
    const line = lines[index];
    if (isFenceDelimiterLine(line)) {
      inBodyFence = !inBodyFence;
      continue;
    }
    if (inBodyFence) continue;

    const match = line.match(/^\s*-\s+(.+?)\s*$/);
    const command = normalizeTaskVerificationCommand(match?.[1]);
    if (!command || isEmptySectionCommand(command, emptyMessage)) continue;
    commands.push(command);
  }

  return commands;
}

function parseTaskVerificationCommands(markdown: string) {
  return parseTaskSectionCommands(
    markdown,
    'Verification Commands',
    'No verification command recorded.',
  );
}

function parseTaskPostVerificationGates(markdown: string) {
  return parseTaskSectionCommands(
    markdown,
    'Post-Verification Gates',
    /^No post-verification gate recorded\./i,
  );
}

function normalizeTaskVerificationCommand(raw: string | undefined) {
  const command = raw?.trim();
  if (!command) return undefined;

  const inlineCodeMatch = command.match(/^(`+)([\s\S]*?)\1$/);
  if (inlineCodeMatch) {
    const fence = inlineCodeMatch[1];
    const inner = inlineCodeMatch[2];
    const runs = inner.match(/`+/g) ?? [];
    if (!runs.some((run) => run.length === fence.length)) {
      return inner.trim() || command;
    }
  }
  return command;
}

function resolveTaskPath(cwd: string, config: AgentLoopConfig, taskPath: string | undefined) {
  if (!taskPath?.trim()) return undefined;
  const cleanPath = taskPath.trim();
  const absolutePath = path.isAbsolute(cleanPath)
    ? path.resolve(cleanPath)
    : path.resolve(cwd, cleanPath);
  const repoRoot = normalizeExistingAncestor(path.resolve(cwd));
  const tasksRoot = normalizeExistingAncestor(path.resolve(cwd, config.paths.tasksDir));

  return {
    cleanPath,
    absolutePath,
    safe:
      isMarkdownTaskPath(cleanPath) &&
      isInsidePath(repoRoot, tasksRoot) &&
      isInsidePath(tasksRoot, normalizeExistingAncestor(absolutePath)),
  };
}

async function readSafeTaskMarkdown(
  cwd: string,
  config: AgentLoopConfig,
  taskPath: string | undefined,
) {
  const resolved = resolveTaskPath(cwd, config, taskPath);
  if (!resolved?.safe) return undefined;

  try {
    return await readFile(resolved.absolutePath, 'utf8');
  } catch {
    return undefined;
  }
}

type VerificationCommandSelection = {
  commands: Array<[VerificationCommandKey, string]>;
  taskCommandsRequested: boolean;
  taskCommandsFound: number;
  taskCommands: string[];
  skippedDuplicateCommands: SkippedDuplicateCommand[];
};

function uniqueCommandEntries(entries: Array<[VerificationCommandKey, string]>) {
  const seen = new Map<string, VerificationCommandKey>();
  const result: Array<[VerificationCommandKey, string]> = [];
  const skippedDuplicateCommands: SkippedDuplicateCommand[] = [];
  for (const [key, command] of entries) {
    const clean = command.trim();
    if (!clean) continue;
    const originalKey = seen.get(clean);
    if (originalKey) {
      skippedDuplicateCommands.push({
        command: clean,
        originalKey,
        duplicateKey: key,
      });
      continue;
    }
    seen.set(clean, key);
    result.push([key, clean]);
  }
  return { commands: result, skippedDuplicateCommands };
}

function notRunConfiguredCommandKeys(
  config: AgentLoopConfig,
  options: VerificationOptions,
  results: VerificationCommandResult[],
) {
  const executedCommands = new Set(results.map((result) => result.command.trim()).filter(Boolean));
  return (['test', 'lint', 'typecheck', 'build'] as const).filter((key) => {
    const configuredCommand = config.commands[key]?.trim();
    if (configuredCommand && executedCommands.has(configuredCommand)) return false;
    if (options.skip?.[key]) return true;
    return !configuredCommand;
  });
}

function renderNotRunItem(
  config: AgentLoopConfig,
  key: VerificationCommandKey,
  redactValue: (value: string) => string = (value) => value,
) {
  if (key === 'custom' || key === 'task' || key === 'post-verification') return key;
  const command = config.commands[key]?.trim();
  return command ? `${key}: ${inlineCode(redactValue(command))}` : key;
}

async function commandEntries(
  config: AgentLoopConfig,
  options: VerificationOptions,
): Promise<VerificationCommandSelection> {
  const configured: Array<[VerificationCommandKey, string]> = [
    ['test', config.commands.test],
    ['lint', config.commands.lint],
    ['typecheck', config.commands.typecheck],
    ['build', config.commands.build],
  ];

  const active = configured.filter(([key, command]) => {
    if (key === 'custom') return false;
    return command && !options.skip?.[key as 'test' | 'lint' | 'typecheck' | 'build'];
  });

  for (const command of options.customCommands ?? []) {
    if (command.trim()) active.push(['custom', command.trim()]);
  }
  let taskCommandsFound = 0;
  let taskCommands: string[] = [];
  if (options.taskCommands) {
    const markdown = await readSafeTaskMarkdown(options.cwd, config, options.taskPath);
    taskCommands = markdown ? parseTaskVerificationCommands(markdown) : [];
    taskCommandsFound = taskCommands.length;
    for (const command of taskCommands) {
      active.push(['task', command]);
    }
  }

  const selectedCommands = uniqueCommandEntries(active);

  return {
    commands: selectedCommands.commands,
    taskCommandsRequested: options.taskCommands === true,
    taskCommandsFound,
    taskCommands,
    skippedDuplicateCommands: selectedCommands.skippedDuplicateCommands,
  };
}

function singleLine(value: string | undefined, limit = 300) {
  const clean = value?.replace(/\s+/g, ' ').trim();
  if (!clean) return undefined;
  return clean.length > limit ? `${clean.slice(0, limit)}...` : clean;
}

function withoutTrailingSlash(value: string) {
  return value.replace(/\/+$/, '');
}

function isEnabledCi(value: string | undefined) {
  const clean = value?.trim().toLowerCase();
  return clean === 'true' || clean === '1';
}

export function detectCiContext(env: NodeJS.ProcessEnv): VerificationCiContext | undefined {
  if (env.GITHUB_ACTIONS === 'true') {
    const serverUrl = withoutTrailingSlash(
      singleLine(env.GITHUB_SERVER_URL) ?? 'https://github.com',
    );
    const repository = singleLine(env.GITHUB_REPOSITORY);
    const runId = singleLine(env.GITHUB_RUN_ID);
    const runUrl =
      repository && runId ? `${serverUrl}/${repository}/actions/runs/${runId}` : undefined;

    return {
      provider: 'github-actions',
      providerName: 'GitHub Actions',
      workflow: singleLine(env.GITHUB_WORKFLOW),
      event: singleLine(env.GITHUB_EVENT_NAME),
      ref: singleLine(env.GITHUB_REF),
      commit: singleLine(env.GITHUB_SHA),
      runUrl,
      runAttempt: singleLine(env.GITHUB_RUN_ATTEMPT),
    };
  }

  if (env.GITLAB_CI === 'true') {
    return {
      provider: 'gitlab-ci',
      providerName: 'GitLab CI',
      workflow: singleLine(env.CI_PROJECT_PATH),
      event: singleLine(env.CI_PIPELINE_SOURCE),
      ref: singleLine(env.CI_COMMIT_REF_NAME),
      commit: singleLine(env.CI_COMMIT_SHA),
      runUrl: singleLine(env.CI_PIPELINE_URL),
    };
  }

  if (env.BUILDKITE === 'true') {
    return {
      provider: 'buildkite',
      providerName: 'Buildkite',
      workflow: singleLine(env.BUILDKITE_PIPELINE_SLUG),
      event: singleLine(env.BUILDKITE_SOURCE),
      ref: singleLine(env.BUILDKITE_BRANCH),
      commit: singleLine(env.BUILDKITE_COMMIT),
      runUrl: singleLine(env.BUILDKITE_BUILD_URL),
    };
  }

  if (isEnabledCi(env.CI)) {
    return {
      provider: 'generic-ci',
      providerName: 'Generic CI',
    };
  }

  return undefined;
}

function renderCiContext(ciContext: VerificationCiContext | undefined) {
  if (!ciContext) return '';

  const lines = [`- Provider: ${ciContext.providerName}`];
  if (ciContext.workflow) lines.push(`- Workflow: ${inlineCode(ciContext.workflow)}`);
  if (ciContext.event) lines.push(`- Event: ${inlineCode(ciContext.event)}`);
  if (ciContext.ref) lines.push(`- Ref: ${inlineCode(ciContext.ref)}`);
  if (ciContext.commit) lines.push(`- Commit: ${inlineCode(ciContext.commit)}`);
  if (ciContext.runUrl) lines.push(`- Run URL: ${inlineCode(ciContext.runUrl)}`);
  if (ciContext.runAttempt) lines.push(`- Run attempt: ${inlineCode(ciContext.runAttempt)}`);

  return `## CI Context
${lines.join('\n')}

`;
}

function renderTaskCommandContext(selection: VerificationCommandSelection) {
  if (!selection.taskCommandsRequested || selection.taskCommandsFound > 0) return '';

  return `## Task Commands
- Task verification commands were requested, but none were found in the task contract.

`;
}

function renderDuplicateCommandContext(
  selection: VerificationCommandSelection,
  redactValue: (value: string) => string = (value) => value,
) {
  if (selection.skippedDuplicateCommands.length === 0) return '';

  return `## Duplicate Commands
${selection.skippedDuplicateCommands
  .map(
    (duplicate) =>
      `- Skipped duplicate ${inlineCode(duplicate.duplicateKey)} command ${inlineCode(
        redactValue(duplicate.command),
      )}; already selected as ${inlineCode(duplicate.originalKey)}.`,
  )
  .join('\n')}

`;
}

function renderCommandEvidence(
  result: VerificationCommandResult,
  redactValue: (value: string) => string = (value) => value,
) {
  return `### ${result.key}: ${inlineCode(redactValue(result.command))}

- Exit code: ${result.exitCode}
- Status: ${result.passed ? 'pass' : 'fail'}
${result.timedOut ? '- Timed out: yes\n' : ''}

${fencedCodeBlock('text', excerpt(result.output || '(no output)'))}`;
}

function renderPostVerificationGatesContext(
  options: {
    requested: boolean;
    foundCount: number;
    results: VerificationCommandResult[];
  },
  redactValue: (value: string) => string = (value) => value,
) {
  if (!options.requested) return '';

  if (options.foundCount === 0) {
    return `## Post-Verification Gates
- Post-verification gates were requested, but none were found in the task contract.

`;
  }

  return `## Post-Verification Gates
${options.results.map((result) => renderCommandEvidence(result, redactValue)).join('\n\n')}

`;
}

function parseTaskMetadata(markdown: string) {
  const lines = markdown.split(/\r?\n/);
  return {
    title: lines
      .find((line) => line.startsWith('# '))
      ?.replace(/^#\s+/, '')
      .trim(),
    type: lines
      .find((line) => line.startsWith('- Task type:'))
      ?.replace('- Task type:', '')
      .trim(),
    status: lines
      .find((line) => line.startsWith('- Status:'))
      ?.replace('- Status:', '')
      .trim(),
  };
}

function isMarkdownTaskPath(taskPath: string) {
  const normalized = taskPath.replace(/\\/g, '/').toLowerCase();
  const segments = normalized.split('/').filter(Boolean);
  return (
    normalized.endsWith('.md') &&
    !segments.some((segment) => segment === '.env' || segment.startsWith('.env.'))
  );
}

async function renderTaskContext(
  cwd: string,
  config: AgentLoopConfig,
  taskPath: string | undefined,
  redactValue: (value: string) => string = (value) => value,
) {
  if (!taskPath?.trim()) return '';

  const resolved = resolveTaskPath(cwd, config, taskPath);
  if (!resolved?.safe) {
    return `## Task Context
- Path: ${inlineCode(redactValue(taskPath.trim()))}
- Status: ${inlineCode('unavailable')}
- Note: Task path must point to a Markdown task contract.

`;
  }

  const displayPath = redactValue(resolved.cleanPath);
  try {
    const markdown = await readFile(resolved.absolutePath, 'utf8');
    const metadata = parseTaskMetadata(markdown);
    const lines = [`- Path: ${inlineCode(displayPath)}`];
    if (metadata.title) lines.push(`- Title: ${inlineCode(redactValue(metadata.title))}`);
    if (metadata.type) lines.push(`- Task type: ${inlineCode(redactValue(metadata.type))}`);
    if (metadata.status) lines.push(`- Status: ${inlineCode(redactValue(metadata.status))}`);

    return `## Task Context
${lines.join('\n')}

`;
  } catch {
    return `## Task Context
- Path: ${inlineCode(displayPath)}
- Status: ${inlineCode('unavailable')}
- Note: Task file could not be read.

`;
  }
}

async function writeFullOutputLogIfTruncated(
  cwd: string,
  reportPath: string,
  results: VerificationCommandResult[],
  redactValue: (value: string) => string = (value) => value,
) {
  const outputTruncated = results.some(
    (result) => (result.output ?? '').length > VERIFY_OUTPUT_EXCERPT_LIMIT,
  );
  if (!outputTruncated) return undefined;

  const fullOutputPath = reportPath.replace(/\.md$/, '.full-output.log');
  const fullOutputContent = `# Full Verification Command Output\n\n${results
    .map(
      (result) =>
        `## ${result.key}: ${redactValue(result.command)}\n- Exit code: ${result.exitCode}\n- Status: ${
          result.passed ? 'pass' : 'fail'
        }\n\n${result.output || '(no output)'}`,
    )
    .join('\n\n')}\n`;
  await writeTextFile(fullOutputPath, fullOutputContent);
  return path.relative(cwd, fullOutputPath).split(path.sep).join('/');
}

export async function runVerification(options: VerificationOptions): Promise<VerificationResult> {
  const timestamp = options.reportTimestamp ?? formatTimestamp();
  const reportPath = await resolveUniqueOutputArtifactPath({
    cwd: options.cwd,
    artifactType: 'report',
    requestedPath: path.join(
      options.config.paths.reportsDir,
      `${timestamp}-verification-report.md`,
    ),
    expectedDir: options.config.paths.reportsDir,
    expectedExtension: '.md',
  });
  const nowIso = options.nowIso ?? new Date().toISOString();
  const env = options.env ?? process.env;
  const ciContext = detectCiContext(env);
  const commandSelection = await commandEntries(options.config, options);
  const commands = commandSelection.commands;

  const results: VerificationCommandResult[] = [];
  const totalCommands = commands.length;
  for (const [commandIndex, [key, command]] of commands.entries()) {
    const index = commandIndex + 1;
    options.onProgress?.({ event: 'start', index, total: totalCommands, key, command });
    const startedAt = Date.now();
    const result = await runVerificationCommand({
      key,
      command,
      cwd: options.cwd,
      env,
      timeoutMs: options.timeoutMs,
    });
    const durationMs = Math.max(0, Date.now() - startedAt);
    options.onProgress?.({
      event: 'finish',
      index,
      total: totalCommands,
      key,
      command,
      status: result.timedOut ? 'timeout' : result.passed ? 'pass' : 'fail',
      exitCode: result.exitCode,
      durationMs,
      ...(result.timedOut ? { timedOut: true } : {}),
    });
    results.push(result);
  }
  const notRun = notRunConfiguredCommandKeys(options.config, options, results);

  const redactionRoots = options.redactPaths
    ? [options.cwd, await realpath(options.cwd).catch(() => options.cwd)]
    : [];
  const redactValue = (value: string) =>
    redactionRoots.length ? redactLocalRoots(value, redactionRoots) : value;
  const reportResults = results.map((result) => ({
    ...result,
    output: redactValue(result.output),
  }));

  let fullOutputRelPath = await writeFullOutputLogIfTruncated(
    options.cwd,
    reportPath,
    reportResults,
    redactValue,
  );

  const statusForResults = (selectedResults: VerificationCommandResult[]) =>
    selectedResults.length === 0
      ? 'not-run'
      : selectedResults.every((result) => result.passed)
        ? 'pass'
        : 'fail';
  const baseOverallStatus = statusForResults(results);
  const branch = await getGitBranch(options.cwd);
  const commit = await getGitCommit(options.cwd);
  const status = await getGitStatus(options.cwd);
  const verifiedStateFingerprint = await computeVerifiedStateFingerprint({
    cwd: options.cwd,
    reportsDir: options.config.paths.reportsDir,
    handoffsDir: options.config.paths.handoffsDir,
  });
  const taskContext = await renderTaskContext(
    options.cwd,
    options.config,
    options.taskPath,
    redactValue,
  );
  const workingTreeStatus = status.trim() ? 'dirty' : 'clean or unavailable';
  const renderMarkdown = (renderOptions: {
    overallStatus: 'pass' | 'fail' | 'not-run';
    allResults: VerificationCommandResult[];
    postVerificationGates: {
      requested: boolean;
      foundCount: number;
      results: VerificationCommandResult[];
    };
  }) => `# Verification Report

- Timestamp: ${inlineCode(nowIso)}
- Repo: ${inlineCode(path.basename(options.cwd))}
- Git branch: ${inlineCode(branch || 'not available')}
- Git commit: ${inlineCode(commit || 'not available')}
- Verified-state fingerprint: ${inlineCode(verifiedStateFingerprint)}
- Working tree: ${inlineCode(workingTreeStatus)}
- Overall status: ${renderOptions.overallStatus}
${fullOutputRelPath ? `- Full untruncated output: ${inlineCode(fullOutputRelPath)}\n` : ''}
${renderCiContext(ciContext)}
${taskContext}
${renderTaskCommandContext(commandSelection)}
${renderDuplicateCommandContext(commandSelection, redactValue)}
${renderFailureSummary(renderOptions.allResults, redactValue)}
## Commands Run
${
  reportResults.length === 0
    ? 'No verification commands were configured or selected.'
    : reportResults.map((result) => renderCommandEvidence(result, redactValue)).join('\n\n')
}

${renderPostVerificationGatesContext(renderOptions.postVerificationGates, redactValue)}
## Not Run
${notRun.length ? notRun.map((item) => `- ${renderNotRunItem(options.config, item, redactValue)}`).join('\n') : '- Nothing skipped.'}

## Recommended Next Actions
${
  renderOptions.overallStatus === 'pass'
    ? '- Review the diff and prepare a handoff summary.'
    : renderOptions.overallStatus === 'fail'
      ? '- Fix failing commands before claiming completion.'
      : '- Add test, lint, typecheck, or build commands to agentloop.config.json.'
}
`;

  const initialPostVerificationGates = {
    requested: options.postVerificationGates === true,
    foundCount: 0,
    results: [],
  };
  const initialMarkdown = renderMarkdown({
    overallStatus: baseOverallStatus,
    allResults: reportResults,
    postVerificationGates: initialPostVerificationGates,
  });
  await writeTextFile(reportPath, initialMarkdown);

  const postVerificationGateCommands = options.postVerificationGates
    ? parseTaskPostVerificationGates(
        (await readSafeTaskMarkdown(options.cwd, options.config, options.taskPath)) ?? '',
      )
    : [];
  const postVerificationGateResults: VerificationCommandResult[] = [];
  for (const [gateIndex, command] of postVerificationGateCommands.entries()) {
    const index = gateIndex + 1;
    options.onProgress?.({
      event: 'start',
      index,
      total: postVerificationGateCommands.length,
      key: 'post-verification',
      command,
    });
    const startedAt = Date.now();
    const result = await runVerificationCommand({
      key: 'post-verification',
      command,
      cwd: options.cwd,
      env,
      timeoutMs: options.timeoutMs,
    });
    const durationMs = Math.max(0, Date.now() - startedAt);
    options.onProgress?.({
      event: 'finish',
      index,
      total: postVerificationGateCommands.length,
      key: 'post-verification',
      command,
      status: result.timedOut ? 'timeout' : result.passed ? 'pass' : 'fail',
      exitCode: result.exitCode,
      durationMs,
      ...(result.timedOut ? { timedOut: true } : {}),
    });
    postVerificationGateResults.push(result);
  }
  const redactedPostVerificationGateResults = postVerificationGateResults.map((result) => ({
    ...result,
    output: redactValue(result.output),
  }));
  const allReportResults = [...reportResults, ...redactedPostVerificationGateResults];
  if (options.postVerificationGates === true) {
    fullOutputRelPath =
      (await writeFullOutputLogIfTruncated(
        options.cwd,
        reportPath,
        allReportResults,
        redactValue,
      )) ?? fullOutputRelPath;
  }
  const overallStatus = statusForResults(allReportResults);
  const postVerificationGates = {
    requested: options.postVerificationGates === true,
    foundCount: postVerificationGateCommands.length,
    commands: postVerificationGateCommands,
    results: redactedPostVerificationGateResults,
  };
  const markdown = renderMarkdown({
    overallStatus,
    allResults: allReportResults,
    postVerificationGates,
  });

  if (options.postVerificationGates === true) await writeTextFile(reportPath, markdown);

  return {
    overallStatus,
    commands: reportResults,
    notRun,
    taskCommands: {
      requested: commandSelection.taskCommandsRequested,
      foundCount: commandSelection.taskCommandsFound,
      commands: commandSelection.taskCommands,
    },
    postVerificationGates,
    skippedDuplicateCommands: commandSelection.skippedDuplicateCommands,
    ciContext,
    markdown,
    reportPath,
  };
}
