import path from 'node:path';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execa } from 'execa';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { contextCommand } from '../src/cli/commands/context.js';
import {
  buildContextBudget,
  renderContextBudgetMarkdown,
  type ContextBudgetSummary,
} from '../src/core/context-budget.js';
import { createDefaultConfig } from '../src/core/config.js';
import * as contextContractModule from '../src/core/context-contract.js';
import {
  buildContextHandleInventory,
  buildContextPack,
  showContextHandle,
} from '../src/core/context-contract.js';
import { AgentLoopError } from '../src/core/errors.js';
import { buildEvidenceMap, type EvidenceMap } from '../src/core/evidence-map.js';
import * as runsModule from '../src/core/runs.js';
import { setActiveTask } from '../src/core/task-state.js';
import {
  buildTokenReceipt,
  estimateHeuristicTokens,
  renderTokenReceiptMarkdown,
  type AgentLoopTokenReceipt,
} from '../src/core/token-receipt.js';
import { makeTempDir, removeTempDir, writeJson } from './helpers.js';

const cliPath = path.resolve('src/cli/index.ts');
const tsxPath = path.resolve('node_modules/.bin/tsx');

let tempDirs: string[] = [];

async function git(cwd: string, args: string[]) {
  return execa('git', args, { cwd });
}

async function createContextFixture() {
  const dir = await makeTempDir();
  tempDirs.push(dir);

  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'user.email', 'agentloopkit@example.com']);
  await git(dir, ['config', 'user.name', 'AgentLoopKit Test']);

  const config = createDefaultConfig({
    name: 'demo',
    type: 'typescript-package',
    packageManager: 'npm',
    commands: { test: 'npm test' },
  });
  await writeJson(path.join(dir, 'agentloop.config.json'), config);
  await mkdir(path.join(dir, '.agentloop/tasks'), { recursive: true });
  await mkdir(path.join(dir, '.agentloop/reports'), { recursive: true });
  await mkdir(path.join(dir, '.agentloop/runs/2026-06-11-12-20-verify'), { recursive: true });

  const taskPath = path.join(dir, '.agentloop/tasks/2026-06-11-fix-auth-copy.md');
  await writeFile(
    taskPath,
    `# Fix auth copy

- Created date: 2026-06-11
- Task type: bugfix
- Status: in-progress

## Problem Statement
Auth copy is unclear.

## Desired Outcome
Users understand the auth redirect.

## Likely Files or Areas
- src/auth

## Acceptance Criteria
- Auth copy is clearer.

## Verification Commands
- npm test -- auth

## Risk Notes
- Auth-adjacent copy changed.
- Local fixture path: ${dir}

## Rollback Notes
Revert the copy change.
`,
  );
  await setActiveTask({ cwd: dir, config, taskPath });

  await writeFile(
    path.join(dir, '.agentloop/reports/2026-06-11-12-20-verification-report.md'),
    '# Verification Report\n\n- Overall status: pass\n',
  );
  await writeJson(path.join(dir, '.agentloop/runs/2026-06-11-12-20-verify/metadata.json'), {
    id: '2026-06-11-12-20-verify',
    command: 'verify',
    createdAt: '2026-06-11-12-20',
    createdAtEpochMs: Date.parse('2026-06-11T12:20:00Z'),
    task: {
      path: '.agentloop/tasks/2026-06-11-fix-auth-copy.md',
      title: 'Fix auth copy',
      status: 'in-progress',
    },
    verificationReportPath: '.agentloop/reports/2026-06-11-12-20-verification-report.md',
    overallStatus: 'pass',
    changedFileCount: 1,
  });
  await writeJson(path.join(dir, '.agentloop/runs/2026-06-11-12-20-verify/changed-files.json'), [
    { status: 'M', path: 'src/auth/copy.ts' },
  ]);

  await mkdir(path.join(dir, 'src/auth'), { recursive: true });
  await writeFile(path.join(dir, 'src/auth/copy.ts'), 'export const copy = "old";\n');
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-m', 'Initial state']);
  await writeFile(path.join(dir, 'src/auth/copy.ts'), 'export const copy = "new";\n');

  return dir;
}

async function createArchivedContextFixture(options: { activePointer?: boolean } = {}) {
  const dir = await makeTempDir();
  tempDirs.push(dir);

  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'user.email', 'agentloopkit@example.com']);
  await git(dir, ['config', 'user.name', 'AgentLoopKit Test']);

  const config = createDefaultConfig({
    name: 'demo',
    type: 'typescript-package',
    packageManager: 'npm',
    commands: { test: 'npm test' },
  });
  await writeJson(path.join(dir, 'agentloop.config.json'), config);
  await mkdir(path.join(dir, '.agentloop/tasks/archive'), { recursive: true });
  await mkdir(path.join(dir, '.agentloop/reports'), { recursive: true });
  await mkdir(path.join(dir, '.agentloop/runs/2026-06-24-08-10-handoff'), { recursive: true });

  const archivedTaskPath = path.join(
    dir,
    '.agentloop/tasks/archive/2026-06-24-release-previous-work.md',
  );
  await writeFile(
    archivedTaskPath,
    `# Release previous work

- Created date: 2026-06-24
- Task type: release
- Status: done

## Problem Statement
Previous release work needed publication.

## Desired Outcome
Previous release evidence is preserved.

## Likely Files or Areas
- README.md

## Acceptance Criteria
- Previous release evidence is archived.

## Verification Commands
- npm test

## Rollback Notes
No active work rollback is needed.
`,
  );
  if (options.activePointer) {
    await setActiveTask({ cwd: dir, config, taskPath: archivedTaskPath });
  }
  await writeFile(
    path.join(dir, '.agentloop/reports/2026-06-24-08-10-verification-report.md'),
    '# Verification Report\n\n- Overall status: pass\n',
  );
  await writeJson(path.join(dir, '.agentloop/runs/2026-06-24-08-10-handoff/metadata.json'), {
    id: '2026-06-24-08-10-handoff',
    command: 'handoff',
    createdAt: '2026-06-24-08-10',
    createdAtEpochMs: Date.parse('2026-06-24T08:10:00Z'),
    task: {
      path: '.agentloop/tasks/2026-06-24-release-previous-work.md',
      title: 'Release previous work',
      status: 'done',
    },
    verificationReportPath: '.agentloop/reports/2026-06-24-08-10-verification-report.md',
    handoffPath: '.agentloop/handoffs/2026-06-24-08-10-pr-summary.md',
    changedFileCount: 0,
  });

  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-m', 'Archived release evidence']);

  return dir;
}

async function createEmptyContextFixture() {
  const dir = await makeTempDir();
  tempDirs.push(dir);

  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'user.email', 'agentloopkit@example.com']);
  await git(dir, ['config', 'user.name', 'AgentLoopKit Test']);

  const config = createDefaultConfig({
    name: 'demo',
    type: 'typescript-package',
    packageManager: 'npm',
    commands: { test: 'npm test' },
  });
  await writeJson(path.join(dir, 'agentloop.config.json'), config);
  await mkdir(path.join(dir, '.agentloop/tasks'), { recursive: true });
  await mkdir(path.join(dir, '.agentloop/reports'), { recursive: true });
  await mkdir(path.join(dir, '.agentloop/runs'), { recursive: true });

  await writeFile(path.join(dir, 'README.md'), '# Demo\n');
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-m', 'Initial state']);

  return dir;
}

describe('context command', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(tempDirs.map(removeTempDir));
    tempDirs = [];
  });

  test('prints a context budget with transparent heuristic estimates', async () => {
    const dir = await createContextFixture();

    const result = await execa(tsxPath, [cliPath, 'context', 'budget', '--redact-paths'], {
      cwd: dir,
    });

    expect(result.stdout).toContain('# AgentLoopKit Context Budget');
    expect(result.stdout).toContain('Estimated changed-file list tokens');
    expect(result.stdout).toContain('not a provider tokenizer or billing meter');
    expect(result.stdout).toContain('agentloop context pack --for codex --goal continue --redact-paths');
    expect(result.stdout).not.toContain(dir);
  });

  test('emits JSON context budget without changed-file detail', async () => {
    const dir = await createContextFixture();

    const result = await execa(tsxPath, [cliPath, 'context', 'budget', '--json'], {
      cwd: dir,
    });
    const payload = JSON.parse(result.stdout);

    expect(payload.contextBudget.heuristic).toBe('chars-divided-by-four');
    expect(payload.evidenceMap.files).toBeUndefined();
    expect(payload.evidenceMap.fileList).toMatchObject({
      omitted: true,
      handle: 'evidence-map:current',
      command: 'agentloop context show evidence-map:current',
    });
    expect(payload.evidenceMap.summary.changedFileCount).toBeGreaterThan(0);
    expect(JSON.stringify(payload)).not.toContain('"coveredByTask"');
  });

  test('redacts local roots in context budget, handles, and pack output', async () => {
    const dir = await createContextFixture();
    const taskPath = path.join(dir, '.agentloop/tasks/2026-06-11-fix-auth-copy.md');
    await writeFile(
      taskPath,
      `# Task mentions ${dir}

- Created date: 2026-06-11
- Task type: bugfix
- Status: in-progress

## Problem Statement
The task title and body can contain ${dir}.

## Desired Outcome
Shareable context output redacts local roots.

## Likely Files or Areas
- src/auth/copy.ts

## Acceptance Criteria
- Context output redacts local roots.

## Verification Commands
- npm test -- auth

## Rollback Notes
Revert the redaction fixture.
`,
    );

    const cases: Array<{ args: string[]; includesUserMetadata: boolean }> = [
      { args: ['context', 'budget', '--redact-paths'], includesUserMetadata: false },
      { args: ['context', 'budget', '--json', '--redact-paths'], includesUserMetadata: true },
      { args: ['context', 'handles', '--redact-paths'], includesUserMetadata: false },
      { args: ['context', 'handles', '--json', '--redact-paths'], includesUserMetadata: false },
      {
        args: ['context', 'pack', '--for', 'codex', '--goal', 'continue', '--redact-paths'],
        includesUserMetadata: true,
      },
      {
        args: [
          'context',
          'pack',
          '--for',
          'codex',
          '--goal',
          'continue',
          '--json',
          '--redact-paths',
        ],
        includesUserMetadata: true,
      },
    ];

    for (const { args, includesUserMetadata } of cases) {
      const result = await execa(tsxPath, [cliPath, ...args], { cwd: dir });
      if (includesUserMetadata) {
        expect(result.stdout, args.join(' ')).toContain('[git-root]');
      }
      expect(result.stdout, args.join(' ')).not.toContain(dir);
    }
  });

  test('prints a context handle inventory with availability and expansion commands', async () => {
    const dir = await createContextFixture();

    const result = await execa(tsxPath, [cliPath, 'context', 'handles', '--redact-paths'], {
      cwd: dir,
    });

    expect(result.stdout).toContain('# AgentLoopKit Context Handles');
    expect(result.stdout).toContain('## Available');
    expect(result.stdout).toContain('`task:active`');
    expect(result.stdout).toContain('`evidence-map:current`');
    expect(result.stdout).toContain('`context-budget:current`');
    expect(result.stdout).toContain('`verification:latest`');
    expect(result.stdout).toContain('`run:latest`');
    expect(result.stdout).toContain('agentloop context show task:active');
    expect(result.stdout).toContain('Use `agentloop context show <handle>` only when needed.');
    expect(result.stdout).not.toContain(dir);
  });

  test('emits JSON context handle inventory for agent discovery', async () => {
    const dir = await createContextFixture();

    const result = await execa(tsxPath, [cliPath, 'context', 'handles', '--json'], {
      cwd: dir,
    });
    const payload = JSON.parse(result.stdout);

    expect(payload.handles.map((handle: { id: string }) => handle.id)).toEqual([
      'task:active',
      'evidence-map:current',
      'context-budget:current',
      'verification:latest',
      'run:latest',
    ]);
    expect(payload.handles.every((handle: { available: boolean }) => handle.available)).toBe(true);
    expect(payload.safety).toMatchObject({
      readOnly: true,
      localEvidenceOnly: true,
      localGitStatus: true,
      verificationCommandsRun: false,
      projectCommandsRun: false,
    });
  });

  test('marks missing context handles unavailable without throwing', async () => {
    const dir = await createEmptyContextFixture();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'npm',
      commands: { test: 'npm test' },
    });

    const inventory = await buildContextHandleInventory({ cwd: dir, config });

    expect(inventory.handles.find((handle) => handle.id === 'task:active')).toMatchObject({
      available: false,
      unavailableReason: 'No active task contract is available.',
    });
    expect(inventory.handles.find((handle) => handle.id === 'verification:latest')).toMatchObject({
      available: false,
      unavailableReason: 'No verification report is available.',
    });
    expect(inventory.handles.find((handle) => handle.id === 'run:latest')).toMatchObject({
      available: false,
      unavailableReason: 'No run ledger entry is available.',
    });
    expect(inventory.handles.find((handle) => handle.id === 'evidence-map:current')).toMatchObject({
      available: true,
    });
    expect(inventory.markdown).toContain('## Unavailable');
    expect(inventory.markdown).toContain('No active task contract is available.');
  });

  test('builds handle inventory without evidence-map run scans', async () => {
    const dir = await createContextFixture();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'npm',
      commands: { test: 'npm test' },
    });
    const listRunsSpy = vi.spyOn(runsModule, 'listRuns');

    const inventory = await buildContextHandleInventory({ cwd: dir, config });

    expect(inventory.handles.find((handle) => handle.id === 'run:latest')).toMatchObject({
      available: true,
    });
    expect(listRunsSpy).toHaveBeenCalledTimes(1);
    expect(listRunsSpy).toHaveBeenCalledWith(dir, { limit: 1, hydrateTask: false });
  });

  test('prints an auditable context pack with receipts and source handles', async () => {
    const dir = await createContextFixture();

    const result = await execa(
      tsxPath,
      [cliPath, 'context', 'pack', '--for', 'codex', '--goal', 'continue', '--redact-paths'],
      { cwd: dir },
    );

    expect(result.stdout).toContain('# AgentLoopKit Context Pack');
    expect(result.stdout).toContain('- Target: `codex`');
    expect(result.stdout).toContain('- Goal: `continue`');
    expect(result.stdout).toContain('## Receipt');
    expect(result.stdout).toContain('## Source Handles');
    expect(result.stdout).toContain('task:active');
    expect(result.stdout).toContain('verification:latest');
    expect(result.stdout).toContain('chat history');
    expect(result.stdout).not.toContain(dir);
  });

  test('emits JSON context packs for software agents', async () => {
    const dir = await createContextFixture();

    const result = await execa(
      tsxPath,
      [cliPath, 'context', 'pack', '--for', 'codex', '--goal', 'continue', '--json'],
      { cwd: dir },
    );
    const payload = JSON.parse(result.stdout);

    expect(payload.target).toBe('codex');
    expect(payload.goal).toBe('continue');
    expect(payload.contextBudget.heuristic).toBe('chars-divided-by-four');
    expect(payload.evidenceMap.files).toBeUndefined();
    expect(payload.evidenceMap.fileList).toMatchObject({
      omitted: true,
      handle: 'evidence-map:current',
      command: 'agentloop context show evidence-map:current',
    });
    expect(payload.evidenceMap.summary.changedFileCount).toBeGreaterThan(0);
    expect(payload.evidenceMap.coverage).toBeTruthy();
    expect(payload.evidenceMap.risk).toBeTruthy();
    expect(payload.evidenceMap.verification).toBeTruthy();
    expect(payload.evidenceMap.nextActions.length).toBeGreaterThan(0);
    expect(JSON.stringify(payload)).not.toContain('"coveredByTask"');
    expect(payload.receipt.included.length).toBeGreaterThan(0);
    expect(payload.receipt.omitted.length).toBeGreaterThan(0);
    expect(payload.handles.some((handle: { id: string }) => handle.id === 'task:active')).toBe(
      true,
    );
    expect(payload.safety).toMatchObject({
      readOnly: true,
      localEvidenceOnly: true,
      localGitStatus: true,
      verificationCommandsRun: false,
      projectCommandsRun: false,
    });
  });

  test('builds context packs with bounded run ledger listings', async () => {
    const dir = await createContextFixture();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'npm',
      commands: { test: 'npm test' },
    });
    const listRunsSpy = vi.spyOn(runsModule, 'listRuns');

    const pack = await buildContextPack({
      cwd: dir,
      config,
      target: 'codex',
      goal: 'continue',
    });

    expect(listRunsSpy).toHaveBeenCalledTimes(2);
    for (const [, options] of listRunsSpy.mock.calls) {
      expect(options?.hydrateTask).toBe(false);
      expect(Number.isFinite(options?.limit)).toBe(true);
    }
    expect(listRunsSpy).toHaveBeenCalledWith(dir, { limit: 1, hydrateTask: false });
    expect(listRunsSpy).toHaveBeenCalledWith(
      dir,
      expect.objectContaining({
        hydrateTask: false,
        limit: 10,
        taskPath: expect.stringContaining('2026-06-11-fix-auth-copy.md'),
      }),
    );
    expect(pack.handles.some((handle) => handle.id === 'run:latest')).toBe(true);
    expect('files' in pack.evidenceMap).toBe(false);
    expect(pack.evidenceMap.fileList).toMatchObject({
      omitted: true,
      handle: 'evidence-map:current',
    });
  });

  test('uses current task metadata for run coverage when stored run metadata is stale', async () => {
    const dir = await createContextFixture();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'npm',
      commands: { test: 'npm test' },
    });
    const taskPath = path.join(dir, '.agentloop/tasks/2026-06-11-fix-auth-copy.md');
    await writeFile(
      taskPath,
      `# Updated auth copy

- Created date: 2026-06-11
- Task type: bugfix
- Status: in-progress

## Problem Statement
Auth copy is unclear.

## Desired Outcome
Users understand the auth redirect.

## Likely Files or Areas
- src/auth

## Acceptance Criteria
- Auth copy is clearer.

## Verification Commands
- npm test -- auth

## Rollback Notes
Revert the copy change.
`,
    );
    const runMetadataPath = path.join(
      dir,
      '.agentloop/runs/2026-06-11-12-20-verify/metadata.json',
    );
    const runMetadata = JSON.parse(await readFile(runMetadataPath, 'utf8')) as Record<
      string,
      unknown
    >;
    await writeJson(runMetadataPath, {
      ...runMetadata,
      task: {
        path: '.agentloop/tasks/archive/2026-06-11-fix-auth-copy.md',
        title: 'Stored stale auth copy',
        status: 'done',
      },
    });

    const evidenceMap = await buildEvidenceMap({
      cwd: dir,
      config,
      taskEvidenceMode: 'current-work',
    });

    expect(evidenceMap.files.find((file) => file.path === 'src/auth/copy.ts')).toMatchObject(
      {
        coveredByRun: true,
        runCoverage: {
          taskTitle: 'Updated auth copy',
        },
      },
    );
  });

  test('shows the latest run handle through a bounded run listing', async () => {
    const dir = await createContextFixture();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'npm',
      commands: { test: 'npm test' },
    });
    const listRunsSpy = vi.spyOn(runsModule, 'listRuns');

    const result = await showContextHandle({
      cwd: dir,
      config,
      handle: 'run:latest',
    });

    expect(result.kind).toBe('run');
    expect(result.content).toContain('2026-06-11-12-20-verify');
    expect(listRunsSpy).toHaveBeenCalledTimes(1);
    expect(listRunsSpy).toHaveBeenCalledWith(dir, { limit: 1, hydrateTask: false });
  });

  test('does not label archived latest-run task evidence as active context', async () => {
    const dir = await createArchivedContextFixture();

    const result = await execa(
      tsxPath,
      [cliPath, 'context', 'pack', '--for', 'codex', '--goal', 'continue', '--json'],
      { cwd: dir },
    );
    const payload = JSON.parse(result.stdout);

    expect(payload.evidenceMap.task).toBeNull();
    expect(payload.handles.some((handle: { id: string }) => handle.id === 'task:active')).toBe(
      false,
    );
    expect(payload.evidenceMap.nextActions[0].command).toBe('agentloop create-task');
    expect(payload.markdown).toContain('- Active task: none');
    expect(payload.markdown).not.toContain('Release previous work');
  });

  test('shows local source truth by handle with optional local-path redaction', async () => {
    const dir = await createContextFixture();

    const result = await execa(tsxPath, [cliPath, 'context', 'show', 'task:active', '--redact-paths'], {
      cwd: dir,
    });

    expect(result.stdout).toContain('# Fix auth copy');
    expect(result.stdout).toContain('## Problem Statement');
    expect(result.stdout).toContain('[git-root]');
    expect(result.stdout).not.toContain(dir);
  });

  test('supports read de-duplication by context handle digest', async () => {
    const dir = await createContextFixture();

    const first = await execa(tsxPath, [cliPath, 'context', 'show', 'task:active', '--json'], {
      cwd: dir,
    });
    const firstPayload = JSON.parse(first.stdout);
    expect(firstPayload.contentDigest).toMatch(/^sha256:/);
    expect(firstPayload.unchanged).toBe(false);
    expect(firstPayload.content).toContain('# Fix auth copy');

    const deduped = await execa(
      tsxPath,
      [cliPath, 'context', 'show', 'task:active', '--json', '--since', firstPayload.contentDigest],
      { cwd: dir },
    );
    const dedupedPayload = JSON.parse(deduped.stdout);
    expect(dedupedPayload).toMatchObject({
      handle: 'task:active',
      unchanged: true,
      contentDigest: firstPayload.contentDigest,
    });
    expect(dedupedPayload.content).toBeUndefined();
    expect(dedupedPayload.message).toContain('unchanged since');

    const full = await execa(
      tsxPath,
      [
        cliPath,
        'context',
        'show',
        'task:active',
        '--json',
        '--since',
        firstPayload.contentDigest,
        '--full',
      ],
      { cwd: dir },
    );
    const fullPayload = JSON.parse(full.stdout);
    expect(fullPayload.unchanged).toBe(true);
    expect(fullPayload.content).toContain('# Fix auth copy');
  });

  test('refuses oversized verification handle expansion', async () => {
    const dir = await createContextFixture();
    await writeFile(
      path.join(dir, '.agentloop/reports/2026-06-11-12-20-verification-report.md'),
      `# Verification Report\n\n${'x'.repeat(1_048_577)}`,
    );

    const result = await execa(
      tsxPath,
      [cliPath, 'context', 'show', 'verification:latest', '--json'],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: 'CONTEXT_HANDLE_FILE_TOO_LARGE',
    });
  });

  test('expands full changed-file detail through the evidence-map handle', async () => {
    const dir = await createContextFixture();

    const result = await execa(
      tsxPath,
      [cliPath, 'context', 'show', 'evidence-map:current', '--json', '--redact-paths'],
      {
        cwd: dir,
      },
    );
    const payload = JSON.parse(result.stdout);

    expect(payload.kind).toBe('evidence-map');
    expect(payload.content).toContain('## Changed Files');
    expect(payload.content).toContain('src/auth/copy.ts');
    expect(payload.content).toContain('covered-by-task');
    expect(payload.content).toContain('covered-by-run:2026-06-11-12-20-verify');
    expect(payload.content).not.toContain(dir);
  });

  test('does not expand an archived active pointer through task active handle', async () => {
    const dir = await createArchivedContextFixture({ activePointer: true });

    const result = await execa(tsxPath, [cliPath, 'context', 'show', 'task:active'], {
      cwd: dir,
      reject: false,
    });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('No active task is available for handle task:active.');
  });

  test('supports research as an explicit context-pack goal', async () => {
    const dir = await createContextFixture();

    const result = await execa(
      tsxPath,
      [cliPath, 'context', 'pack', '--for', 'generic', '--goal', 'research', '--json'],
      { cwd: dir },
    );
    const payload = JSON.parse(result.stdout);

    expect(payload.goal).toBe('research');
    expect(payload.markdown).toContain('Use this pack to continue local research');
  });

  test('redacts Windows local root paths inside run:latest JSON payload before digesting', async () => {
    const winRoot = 'C:\\Users\\dev\\repo';
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'npm',
      commands: { test: 'npm test' },
    });
    vi.spyOn(runsModule, 'listRuns').mockResolvedValue([
      {
        id: '2026-06-11-12-20-verify',
        command: 'verify',
        createdAt: '2026-06-11-12-20',
        task: null,
        changedFileCount: 1,
      },
    ]);
    vi.spyOn(runsModule, 'readRun').mockResolvedValue({
      metadata: {
        id: '2026-06-11-12-20-verify',
        command: 'verify',
        createdAt: '2026-06-11-12-20',
        createdAtEpochMs: Date.parse('2026-06-11T12:20:00Z'),
        task: null,
        changedFileCount: 1,
      },
      score: null,
      diffStat: `Modified ${winRoot}\\src\\auth\\copy.ts`,
      changedFiles: [
        { status: 'M', path: 'src/auth/copy.ts', hash: 'internal-hash' } as runsModule.RunRecord['changedFiles'][number],
      ],
    });

    const result = await showContextHandle({
      cwd: winRoot,
      config,
      handle: 'run:latest',
      redactPaths: true,
    });

    expect(result.content).toBeDefined();
    expect(result.content).toContain('[git-root]');
    expect(result.content).not.toContain('C:\\\\Users\\\\dev\\\\repo');
    expect(result.content).not.toContain('C:\\Users\\dev\\repo');
    expect(result.content).not.toContain('internal-hash');
    const expectedDigest = `sha256:${createHash('sha256').update(result.content ?? '').digest('hex')}`;
    expect(result.contentDigest).toBe(expectedDigest);
  });

  test('emits JSON error envelope for context budget, handles, and pack on AgentLoopError', async () => {
    const dir = await createContextFixture();
    const outsideDir = await makeTempDir();
    tempDirs.push(outsideDir);
    const runsDir = path.join(dir, '.agentloop/runs');
    await rm(runsDir, { recursive: true, force: true });
    await symlink(outsideDir, runsDir);

    const subcommands: string[][] = [
      ['context', 'budget', '--json'],
      ['context', 'handles', '--json'],
      ['context', 'pack', '--json'],
    ];

    for (const args of subcommands) {
      const result = await execa(tsxPath, [cliPath, ...args], {
        cwd: dir,
        reject: false,
      });
      expect(result.exitCode, args.join(' ')).toBe(1);
      expect(result.stderr, args.join(' ')).toBe('');
      const payload = JSON.parse(result.stdout);
      expect(payload.error).toMatchObject({
        code: 'RUN_PATH_INVALID',
        message: expect.any(String),
      });
    }
  });

  test('handles AgentLoopError directly inside contextCommand actions when --json is set', async () => {
    const dir = await createContextFixture();
    const originalCwd = process.cwd();
    const previousExitCode = process.exitCode;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(contextContractModule, 'buildContextBudgetContract').mockRejectedValue(
      new AgentLoopError('Budget exploded', 'RUN_PATH_INVALID'),
    );
    vi.spyOn(contextContractModule, 'buildContextHandleInventory').mockRejectedValue(
      new AgentLoopError('Handles exploded', 'RUN_PATH_INVALID'),
    );
    vi.spyOn(contextContractModule, 'buildContextPack').mockRejectedValue(
      new AgentLoopError('Pack exploded', 'RUN_PATH_INVALID'),
    );

    try {
      process.chdir(dir);
      for (const [args, message] of [
        [['budget', '--json'], 'Budget exploded'],
        [['handles', '--json'], 'Handles exploded'],
        [['pack', '--json'], 'Pack exploded'],
      ] as const) {
        logSpy.mockClear();
        process.exitCode = undefined;
        await contextCommand().parseAsync([...args], { from: 'user' });
        expect(process.exitCode).toBe(1);
        expect(JSON.parse(String(logSpy.mock.calls[0]?.[0]))).toEqual({
          error: { code: 'RUN_PATH_INVALID', message },
        });
      }
    } finally {
      process.chdir(originalCwd);
      process.exitCode = previousExitCode;
    }
  });
});

describe('token receipt and context budget', () => {
  const baseBudget: ContextBudgetSummary = {
    heuristic: 'chars-divided-by-four',
    changedFileCount: 1,
    nonEvidenceChangedFileCount: 1,
    estimatedFileListTokens: 100,
    estimatedResumePackTokens: 40,
    savingsCommand: 'agentloop resume-pack --for codex --redact-paths',
    note: 'Heuristic estimate.',
  };

  function makeSyntheticEvidenceMap(overrides?: Partial<EvidenceMap['summary']>): EvidenceMap {
    return {
      summary: {
        reviewability: 'reviewable',
        changedFileCount: 2,
        nonEvidenceChangedFileCount: 1,
        agentLoopEvidenceChangedFileCount: 1,
        ...overrides,
      },
      task: null,
      verification: {
        status: 'pass',
        fresh: true,
        label: 'fresh',
      },
      files: [],
      coverage: {
        coveredFileCount: 0,
        unexplainedFileCount: 0,
        forbiddenFileCount: 0,
        unexplainedExamples: [],
      },
      risk: {
        riskSensitiveFileCount: 0,
        riskSensitiveExamples: [],
      },
      nextActions: [],
      claims: [],
    };
  }

  test('estimateHeuristicTokens handles empty, rounding, and non-string runtime values', () => {
    expect(estimateHeuristicTokens('')).toBe(0);
    expect(estimateHeuristicTokens('a')).toBe(1);
    expect(estimateHeuristicTokens('abcd')).toBe(1);
    expect(estimateHeuristicTokens('abcde')).toBe(2);
    expect(estimateHeuristicTokens(123 as unknown as string)).toBe(0);
    expect(estimateHeuristicTokens({} as unknown as string)).toBe(0);
    expect(estimateHeuristicTokens(null as unknown as string)).toBe(0);
    expect(estimateHeuristicTokens(undefined as unknown as string)).toBe(0);
  });

  test('buildTokenReceipt clamps non-finite, negative, and overflowing values', () => {
    const cases: Array<{
      name: string;
      broad: number;
      compact: number;
      output: unknown;
      expectedBroad: number;
      expectedCompact: number;
      expectedOverhead: number;
      expectedGross: number;
      expectedNet: number;
      expectedWarning: string;
    }> = [
      {
        name: 'NaN inputs',
        broad: Number.NaN,
        compact: Number.NaN,
        output: 123,
        expectedBroad: 0,
        expectedCompact: 0,
        expectedOverhead: 0,
        expectedGross: 0,
        expectedNet: 0,
        expectedWarning: 'No changed-file context to compact yet.',
      },
      {
        name: 'Infinity and -Infinity',
        broad: Number.POSITIVE_INFINITY,
        compact: Number.NEGATIVE_INFINITY,
        output: 'abcd',
        expectedBroad: 0,
        expectedCompact: 0,
        expectedOverhead: 1,
        expectedGross: 0,
        expectedNet: -1,
        expectedWarning: 'No changed-file context to compact yet.',
      },
      {
        name: 'negative inputs',
        broad: -10,
        compact: -50,
        output: '',
        expectedBroad: 0,
        expectedCompact: 0,
        expectedOverhead: 0,
        expectedGross: 0,
        expectedNet: 0,
        expectedWarning: 'No changed-file context to compact yet.',
      },
      {
        name: 'Number.MAX_VALUE overflow',
        broad: Number.MAX_VALUE,
        compact: -Number.MAX_VALUE,
        output: '',
        expectedBroad: Number.MAX_SAFE_INTEGER,
        expectedCompact: 0,
        expectedOverhead: 0,
        expectedGross: Number.MAX_SAFE_INTEGER,
        expectedNet: Number.MAX_SAFE_INTEGER,
        expectedWarning:
          'AgentLoopKit estimates this compact evidence path saves context for this repo state.',
      },
      {
        name: 'fractional inputs',
        broad: 10.9,
        compact: 4.2,
        output: 'abcd',
        expectedBroad: 10,
        expectedCompact: 4,
        expectedOverhead: 1,
        expectedGross: 6,
        expectedNet: 5,
        expectedWarning:
          'AgentLoopKit estimates this compact evidence path saves context for this repo state.',
      },
      {
        name: 'zero net reduction warns',
        broad: 10,
        compact: 8,
        output: '12345678',
        expectedBroad: 10,
        expectedCompact: 8,
        expectedOverhead: 2,
        expectedGross: 2,
        expectedNet: 0,
        expectedWarning:
          'AgentLoopKit may cost more context than it avoids for this repo state. Use compact output or narrow scope.',
      },
      {
        name: 'negative net reduction warns',
        broad: 10,
        compact: 15,
        output: 'abcd',
        expectedBroad: 10,
        expectedCompact: 15,
        expectedOverhead: 1,
        expectedGross: -5,
        expectedNet: -6,
        expectedWarning:
          'AgentLoopKit may cost more context than it avoids for this repo state. Use compact output or narrow scope.',
      },
    ];

    for (const tc of cases) {
      const receipt = buildTokenReceipt({
        contextBudget: {
          ...baseBudget,
          estimatedFileListTokens: tc.broad,
          estimatedResumePackTokens: tc.compact,
        },
        agentLoopOutput: tc.output as string,
      });
      const roundTripped = JSON.parse(JSON.stringify(receipt)) as AgentLoopTokenReceipt;

      expect(Number.isFinite(roundTripped.estimatedBroadContextTokens), tc.name).toBe(true);
      expect(Number.isFinite(roundTripped.estimatedCompactContextTokens), tc.name).toBe(true);
      expect(Number.isFinite(roundTripped.estimatedAgentLoopOverheadTokens), tc.name).toBe(true);
      expect(Number.isFinite(roundTripped.estimatedGrossContextReductionTokens), tc.name).toBe(
        true,
      );
      expect(Number.isFinite(roundTripped.estimatedNetContextReductionTokens), tc.name).toBe(true);
      expect(roundTripped.estimatedBroadContextTokens, tc.name).toBe(tc.expectedBroad);
      expect(roundTripped.estimatedCompactContextTokens, tc.name).toBe(tc.expectedCompact);
      expect(roundTripped.estimatedAgentLoopOverheadTokens, tc.name).toBe(tc.expectedOverhead);
      expect(roundTripped.estimatedGrossContextReductionTokens, tc.name).toBe(tc.expectedGross);
      expect(roundTripped.estimatedNetContextReductionTokens, tc.name).toBe(tc.expectedNet);
      expect(roundTripped.warning, tc.name).toBe(tc.expectedWarning);
    }
  });

  test('renderTokenReceiptMarkdown escapes markdown and tolerates malformed receipts', () => {
    const escaped = renderTokenReceiptMarkdown({
      heuristic: 'chars-divided-by-four',
      estimatedBroadContextTokens: 10,
      estimatedCompactContextTokens: 4,
      estimatedAgentLoopOverheadTokens: 1,
      estimatedGrossContextReductionTokens: 6,
      estimatedNetContextReductionTokens: 5,
      savingsCommand: 'cmd `with` backticks\nline2',
      warning: 'Warning [link](https://example.com) *bold*',
      note: 'Note _italic_',
    });
    expect(escaped).toContain('``cmd `with` backticks\\nline2``');
    expect(escaped).toContain('\\[link\\]\\(https://example.com\\) \\*bold\\*');
    expect(escaped).toContain('Note \\_italic\\_');

    const malformed = renderTokenReceiptMarkdown({
      heuristic: undefined,
      estimatedBroadContextTokens: 0,
      estimatedCompactContextTokens: 0,
      estimatedAgentLoopOverheadTokens: 0,
      estimatedGrossContextReductionTokens: 0,
      estimatedNetContextReductionTokens: 0,
      savingsCommand: 42,
      warning: null,
      note: {},
    } as unknown as AgentLoopTokenReceipt);
    expect(malformed).toContain('## Token Receipt');
    expect(malformed).toContain('- Compact command: ``');
    expect(malformed).toContain('- Warning: ');
    expect(malformed).toContain('- Note: ');
  });

  test('buildContextBudget clamps invalid summary counts in JSON and markdown output', () => {
    for (const [changedFileCount, nonEvidenceChangedFileCount] of [
      [Number.NaN, Number.NEGATIVE_INFINITY],
      [Number.POSITIVE_INFINITY, -5],
      [-1, 0],
    ]) {
      const budget = buildContextBudget({
        evidenceMap: makeSyntheticEvidenceMap({
          changedFileCount,
          nonEvidenceChangedFileCount,
        }),
      });
      const json = JSON.parse(JSON.stringify(budget)) as ContextBudgetSummary;
      expect(json.changedFileCount).toBe(0);
      expect(json.nonEvidenceChangedFileCount).toBe(0);

      const markdown = renderContextBudgetMarkdown(budget);
      expect(markdown).toContain('- Changed files: `0` total; `0` non-evidence.');
    }

    const markdown = renderContextBudgetMarkdown({
      ...baseBudget,
      savingsCommand: 'cmd `x`',
      note: 'Estimate [heuristic] *only*',
    });
    expect(markdown).toContain('`` cmd `x` ``');
    expect(markdown).toContain('Estimate \\[heuristic\\] \\*only\\*');
  });
});
