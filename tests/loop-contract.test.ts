import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execa } from 'execa';
import { afterEach, describe, expect, test } from 'vitest';
import { createDefaultConfig } from '../src/core/config.js';
import { analyzeContract } from '../src/core/harden.js';
import { executeLoopRunner, parseLoopRunnerCommand } from '../src/core/loop-runner.js';
import { makeTempDir, removeTempDir, writeJson } from './helpers.js';

const cliPath = path.resolve('src/cli/index.ts');
const tsxPath = path.resolve('node_modules/.bin/tsx');

let tempDirs: string[] = [];

async function git(cwd: string, args: string[]) {
  return execa('git', args, { cwd });
}

async function createLoopFixture() {
  const dir = await makeTempDir();
  tempDirs.push(dir);

  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'user.email', 'agentloopkit@example.com']);
  await git(dir, ['config', 'user.name', 'AgentLoopKit Test']);

  const config = createDefaultConfig({
    name: 'demo',
    type: 'typescript-package',
    packageManager: 'npm',
    commands: {
      test: 'npm test',
      lint: 'npm run lint',
      typecheck: 'npm run typecheck',
      build: 'npm run build',
    },
  });
  await writeJson(path.join(dir, 'agentloop.config.json'), config);
  await mkdir(path.join(dir, '.agentloop/tasks'), { recursive: true });
  await mkdir(path.join(dir, '.agentloop/reports'), { recursive: true });
  await mkdir(path.join(dir, 'src/auth'), { recursive: true });
  await writeFile(path.join(dir, 'src/auth/copy.ts'), 'export const copy = "old";\n');
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-m', 'Initial state']);

  return dir;
}

describe('loop command', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.map(removeTempDir));
    tempDirs = [];
  });

  test('creates a local loop contract and a native AgentLoop task', async () => {
    const dir = await createLoopFixture();

    const result = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'Keep AgentLoopKit release-ready',
        '--cadence',
        'manual',
        '--budget-tokens',
        '50000',
        '--max-iterations',
        '5',
        '--json',
      ],
      { cwd: dir },
    );
    const payload = JSON.parse(result.stdout);

    expect(payload.loop).toMatchObject({
      schemaVersion: '1.0',
      kind: 'agentloop-loop',
      goal: 'Keep AgentLoopKit release-ready',
      cadence: 'manual',
      status: 'active',
      budget: {
        maxEstimatedTokens: 50000,
        maxIterations: 5,
        usedEstimatedTokens: 0,
      },
      controls: {
        agentNeutral: true,
        externalAgentExecution: false,
        localEvidenceOnly: true,
      },
    });
    expect(payload.loop.id).toMatch(/keep-agentloopkit-release-ready/);
    expect(payload.loop.task.nativeTaskPath).toMatch(/^\.agentloop\/tasks\/.+\.md$/);
    expect(payload.loop.latestTokenReceipt).toMatchObject({
      heuristic: 'chars-divided-by-four',
      warning: expect.any(String),
    });

    const loopPath = path.join(dir, payload.loop.path);
    const taskPath = path.join(dir, payload.loop.task.nativeTaskPath);
    const storedLoop = JSON.parse(await readFile(loopPath, 'utf8'));
    const taskMarkdown = await readFile(taskPath, 'utf8');

    expect(storedLoop.goal).toBe('Keep AgentLoopKit release-ready');
    expect(storedLoop.iterations).toEqual([]);
    expect(taskMarkdown).toContain('# Loop: Keep AgentLoopKit release-ready');
    expect(taskMarkdown).toContain('- README.md');
    expect(taskMarkdown).toContain('- CHANGELOG.md');
    expect(taskMarkdown).toContain('- AGENTS.md');
    expect(taskMarkdown).toContain('- AGENTLOOP.md');
    expect(taskMarkdown).toContain('- DECISIONS.md');
    expect(taskMarkdown).toContain(
      "iterations` array records a readiness status and token receipt after every tick.",
    );
    expect(taskMarkdown).toContain('## Files or Areas Not to Touch');
    expect(taskMarkdown).toContain('- .github/workflows/');
    expect(taskMarkdown).toContain('- package.json');
    expect(payload.markdown).toContain('AgentLoopKit will not execute a coding agent for this loop.');

    const spots = analyzeContract(taskMarkdown);
    expect(spots.filter((s) => s.severity === 'blocking')).toHaveLength(0);
  });

  test('generated task contract has no blocking soft spots when the goal shares words with Non-Goals', async () => {
    const dir = await createLoopFixture();

    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'Keep the agent runner green',
        '--cadence',
        'manual',
        '--json',
      ],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    const taskPath = path.join(dir, created.loop.task.nativeTaskPath);
    const taskMarkdown = await readFile(taskPath, 'utf8');

    const spots = analyzeContract(taskMarkdown);
    expect(spots.filter((s) => s.severity === 'blocking')).toHaveLength(0);
  });

  test('generated task contract has no blocking soft spots for a colliding goal with a configured runner', async () => {
    const dir = await createLoopFixture();

    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'Automate publish and merge checks for the agent runner',
        '--runner-command',
        'node src/runner.mjs',
        '--json',
      ],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    const taskPath = path.join(dir, created.loop.task.nativeTaskPath);
    const taskMarkdown = await readFile(taskPath, 'utf8');

    const spots = analyzeContract(taskMarkdown);
    expect(spots.filter((s) => s.severity === 'blocking')).toHaveLength(0);
  });

  test('creates dogfood loop presets without running their suggested commands', async () => {
    const dir = await createLoopFixture();

    const result = await execa(
      tsxPath,
      [cliPath, 'loop', 'create', '--preset', 'agentloopkit-maintenance', '--json'],
      { cwd: dir },
    );
    const payload = JSON.parse(result.stdout);

    expect(payload.loop.goal).toContain('Keep AgentLoopKit tests, docs, release proof, and gates healthy');
    expect(payload.loop.suggestedCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ command: 'npm run maintenance:check' }),
        expect.objectContaining({ command: 'npx --yes projscan doctor --format markdown' }),
        expect.objectContaining({ command: 'agentloop check-gates --strict' }),
      ]),
    );
    expect(payload.loop.safety).toMatchObject({
      commandsExecuted: [],
      writesLoopContract: true,
      writesNativeTask: true,
    });
  });

  test('records loop ticks with readiness, token ledger, and deterministic stop decisions', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'Tighten auth copy',
        '--budget-tokens',
        '9000',
        '--max-iterations',
        '3',
        '--json',
      ],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    await writeFile(path.join(dir, 'src/auth/copy.ts'), 'export const copy = "new";\n');

    const tickResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'tick', '--id', created.loop.id, '--json'],
      { cwd: dir },
    );
    const tick = JSON.parse(tickResult.stdout);

    expect(tick.iteration).toMatchObject({
      index: 1,
      decision: 'continue',
      readinessStatus: 'blocked',
      contextHandles: expect.arrayContaining(['task:active', 'evidence-map:current']),
    });
    expect(tick.iteration.tokenReceipt).toMatchObject({
      estimatedBroadContextTokens: expect.any(Number),
      estimatedCompactContextTokens: expect.any(Number),
      estimatedAgentLoopOverheadTokens: expect.any(Number),
      estimatedNetContextReductionTokens: expect.any(Number),
    });
    expect(tick.loop.budget.usedEstimatedTokens).toBeGreaterThan(0);
    expect(tick.loop.iterations).toHaveLength(1);
    expect(tick.loop.safety.commandsExecuted).toEqual([]);

    const statusResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'status', '--id', created.loop.id, '--json'],
      { cwd: dir },
    );
    const status = JSON.parse(statusResult.stdout);
    expect(status.loop.iterations).toHaveLength(1);
    expect(status.summary).toMatchObject({
      iterations: 1,
      status: 'active',
      usedEstimatedTokens: expect.any(Number),
    });
  });

  test('blocks loop ticks when readiness gates need human scope review', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'create', '--goal', 'Narrow scope tick', '--json'],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    await writeFile(path.join(dir, 'package.json'), '{"name":"drift"}\n');

    const tickResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'tick', '--id', created.loop.id, '--json'],
      { cwd: dir },
    );
    const tick = JSON.parse(tickResult.stdout);

    expect(tick.iteration).toMatchObject({
      index: 1,
      decision: 'ask-human',
      readinessStatus: 'blocked',
      stopReason: 'readiness gates need human review',
      nextAction: 'agentloop guard --redact-paths',
    });
    expect(tick.loop.status).toBe('blocked');
    expect(tick.loop.stopReason).toBe('readiness gates need human review');
  });

  test('asks for human review (not continue) when the active task has a blocking soft spot and nothing else is dirty', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'create', '--goal', 'Soft-spot-blocked tick', '--json'],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    const taskPath = path.join(dir, created.loop.task.nativeTaskPath);
    const taskMarkdown = await readFile(taskPath, 'utf8');

    // Empty out "Files or Areas Not to Touch" so the contract-hardening gate
    // has exactly one blocking (unbounded-scope) soft spot and nothing else
    // in the repo is dirty — a regression here would burn a loop iteration
    // with `decision: 'continue'` instead of asking a human to harden.
    const emptied = taskMarkdown.replace(
      /## Files or Areas Not to Touch\n(?:- .*\n)+/,
      '## Files or Areas Not to Touch\n- None recorded yet.\n',
    );
    expect(emptied).not.toBe(taskMarkdown);
    const blockingSpots = analyzeContract(emptied).filter((s) => s.severity === 'blocking');
    expect(blockingSpots).toHaveLength(1);
    expect(blockingSpots[0].type).toBe('unbounded-scope');
    await writeFile(taskPath, emptied);

    const tickResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'tick', '--id', created.loop.id, '--json'],
      { cwd: dir },
    );
    const tick = JSON.parse(tickResult.stdout);

    expect(tick.iteration).toMatchObject({
      index: 1,
      decision: 'ask-human',
      readinessStatus: 'blocked',
      stopReason: 'readiness gates need human review',
      nextAction: 'agentloop harden',
    });
    expect(tick.loop.status).toBe('blocked');
    expect(tick.loop.stopReason).toBe('readiness gates need human review');
  });

  test('rejects ticks while a loop is blocked for human review', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'create', '--goal', 'Blocked loop tick', '--json'],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    await writeFile(path.join(dir, 'package.json'), '{"name":"drift"}\n');
    await execa(tsxPath, [cliPath, 'loop', 'tick', '--id', created.loop.id, '--json'], {
      cwd: dir,
    });

    const result = await execa(
      tsxPath,
      [cliPath, 'loop', 'tick', '--id', created.loop.id, '--json'],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: 'LOOP_BLOCKED',
    });
  });

  test('runs an explicitly configured runner and records command evidence', async () => {
    const dir = await createLoopFixture();
    await writeFile(
      path.join(dir, 'src/runner.mjs'),
      [
        "import { writeFileSync } from 'node:fs';",
        "writeFileSync('src/auth/copy.ts', 'export const copy = \"runner\";\\n');",
        "console.log('runner completed');",
        '',
      ].join('\n'),
    );
    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'Runner loop',
        '--runner-command',
        'node src/runner.mjs',
        '--runner-timeout-ms',
        '5000',
        '--json',
      ],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);

    const runResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'run', '--id', created.loop.id, '--json'],
      { cwd: dir },
    );
    const run = JSON.parse(runResult.stdout);

    expect(run.iteration.runner).toMatchObject({
      command: 'node src/runner.mjs',
      exitCode: 0,
      status: 'passed',
      shell: false,
      outputExcerpt: expect.stringContaining('runner completed'),
    });
    expect(run.iteration.runner.changedFilesAfter).toContain('src/auth/copy.ts');
    expect(run.loop.safety.commandsExecuted).toEqual(['node src/runner.mjs']);
    expect(run.loop.iterations).toHaveLength(1);
    expect(run.markdown).toContain('Runner: `passed`');
  });

  test('rejects loop run when no runner is configured', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'create', '--goal', 'No runner loop', '--json'],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);

    const result = await execa(
      tsxPath,
      [cliPath, 'loop', 'run', '--id', created.loop.id, '--json'],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: 'LOOP_RUNNER_REQUIRED',
    });
  });

  test('rejects unconfigured runner command overrides', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'Pinned runner loop',
        '--runner-command',
        'node runner.mjs',
        '--json',
      ],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);

    const result = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'run',
        '--id',
        created.loop.id,
        '--command',
        'node other-runner.mjs',
        '--json',
      ],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: 'LOOP_RUNNER_NOT_ALLOWED',
    });
  });

  test('rejects unsafe runner shell syntax and protected commands', async () => {
    const dir = await createLoopFixture();

    const shellResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'Unsafe shell loop',
        '--runner-command',
        'node runner.mjs && rm -rf .',
        '--json',
      ],
      { cwd: dir, reject: false },
    );
    const publishResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'Unsafe publish loop',
        '--runner-command',
        'npm publish',
        '--json',
      ],
      { cwd: dir, reject: false },
    );
    const gitCommitResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'Unsafe git loop',
        '--runner-command',
        'git commit -am change',
        '--json',
      ],
      { cwd: dir, reject: false },
    );

    expect(shellResult.exitCode).toBe(1);
    expect(JSON.parse(shellResult.stdout).error).toMatchObject({
      code: 'LOOP_RUNNER_COMMAND_UNSAFE',
    });
    expect(publishResult.exitCode).toBe(1);
    expect(JSON.parse(publishResult.stdout).error).toMatchObject({
      code: 'LOOP_RUNNER_COMMAND_BLOCKED',
    });
    expect(gitCommitResult.exitCode).toBe(1);
    expect(JSON.parse(gitCommitResult.stdout).error).toMatchObject({
      code: 'LOOP_RUNNER_COMMAND_BLOCKED',
    });
  });

  test('does not run configured runners after a loop reaches max iterations', async () => {
    const dir = await createLoopFixture();
    await writeFile(
      path.join(dir, 'src/runner.mjs'),
      [
        "import { appendFileSync } from 'node:fs';",
        "appendFileSync('src/runner-count.txt', 'run\\n');",
        '',
      ].join('\n'),
    );
    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'One run loop',
        '--max-iterations',
        '1',
        '--runner-command',
        'node src/runner.mjs',
        '--json',
      ],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    await execa(tsxPath, [cliPath, 'loop', 'run', '--id', created.loop.id, '--json'], {
      cwd: dir,
    });

    const result = await execa(
      tsxPath,
      [cliPath, 'loop', 'run', '--id', created.loop.id, '--json'],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: 'LOOP_TERMINAL',
    });
    expect(await readFile(path.join(dir, 'src/runner-count.txt'), 'utf8')).toBe('run\n');
  });

  test('stops a loop when max iterations are exhausted', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'One pass only',
        '--max-iterations',
        '1',
        '--json',
      ],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);

    const tickResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'tick', '--id', created.loop.id, '--json'],
      { cwd: dir },
    );
    const tick = JSON.parse(tickResult.stdout);

    expect(tick.iteration.decision).toBe('stop');
    expect(tick.loop.status).toBe('stopped');
    expect(tick.loop.stopReason).toContain('maximum iteration count');
  });

  test('rejects ticks after a loop reaches a terminal state', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'One terminal pass',
        '--max-iterations',
        '1',
        '--json',
      ],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    await execa(tsxPath, [cliPath, 'loop', 'tick', '--id', created.loop.id, '--json'], {
      cwd: dir,
    });

    const result = await execa(
      tsxPath,
      [cliPath, 'loop', 'tick', '--id', created.loop.id, '--json'],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: 'LOOP_TERMINAL',
    });
  });

  test('prints a loop scorecard with autonomous continuation signals', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'Score autonomous loop',
        '--runner-command',
        'node src/runner.mjs',
        '--budget-tokens',
        '9000',
        '--max-iterations',
        '5',
        '--json',
      ],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    await writeFile(path.join(dir, 'src/auth/copy.ts'), 'export const copy = "changed";\n');

    const result = await execa(
      tsxPath,
      [cliPath, 'loop', 'scorecard', '--id', created.loop.id, '--json'],
      { cwd: dir },
    );
    const scorecard = JSON.parse(result.stdout);

    expect(scorecard.decision).toBe('continue');
    expect(scorecard.loop).toMatchObject({
      id: created.loop.id,
      status: 'active',
      iterations: 0,
      maxIterations: 5,
      runnerConfigured: true,
    });
    expect(scorecard.readiness).toMatchObject({
      status: 'blocked',
      nextAction: expect.any(String),
    });
    expect(scorecard.tokenBudget).toMatchObject({
      maxEstimatedTokens: 9000,
      usedEstimatedTokens: 0,
      remainingEstimatedTokens: 9000,
      latestNetContextReductionTokens: expect.any(Number),
    });
    expect(scorecard.guardrails).toMatchObject({
      explicitRunnerRequired: true,
      shell: false,
      rejectShellMetacharacters: true,
      runnerCommand: 'node src/runner.mjs',
    });
    expect(scorecard.context).toMatchObject({
      handles: expect.arrayContaining(['task:active', 'evidence-map:current']),
      reviewability: expect.any(String),
      unexplainedChangedFiles: expect.any(Number),
      verificationFreshness: expect.any(String),
    });
    expect(scorecard.reasons.length).toBeGreaterThan(0);
    expect(scorecard.safety).toMatchObject({
      readOnly: true,
      runnerExecuted: false,
      verificationCommandsRun: false,
      projectCommandsRun: false,
    });
  });

  test('reports ready before iteration exhaustion when gates already pass', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'Ready exhausted loop',
        '--max-iterations',
        '1',
        '--json',
      ],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    await writeFile(path.join(dir, 'src/auth/copy.ts'), 'export const copy = "ready";\n');

    const runId = '2026-06-28-12-00-verify';
    await mkdir(path.join(dir, '.agentloop/runs', runId), { recursive: true });
    await writeFile(
      path.join(dir, '.agentloop/reports/2026-06-28-12-00-verification-report.md'),
      '# Verification Report\n\n- Overall status: pass\n',
    );
    await writeJson(path.join(dir, '.agentloop/runs', runId, 'metadata.json'), {
      id: runId,
      command: 'verify',
      createdAt: '2026-06-28-12-00',
      createdAtEpochMs: Date.parse('2026-06-28T12:00:00Z'),
      task: {
        path: created.loop.task.nativeTaskPath,
        title: 'Loop: Ready exhausted loop',
        status: 'in-progress',
      },
      verificationReportPath: '.agentloop/reports/2026-06-28-12-00-verification-report.md',
      overallStatus: 'pass',
      changedFileCount: 1,
    });
    await writeJson(path.join(dir, '.agentloop/runs', runId, 'changed-files.json'), [
      { status: 'M', path: 'src/auth/copy.ts' },
    ]);

    const loopPath = path.join(dir, created.loop.path);
    const loop = JSON.parse(await readFile(loopPath, 'utf8'));
    loop.iterations = [
      {
        index: 1,
        createdAt: '2026-06-28T12:01:00.000Z',
        readinessStatus: 'blocked',
        decision: 'continue',
        nextAction: 'agentloop ready --strict',
        contextHandles: [],
        tokenReceipt: loop.latestTokenReceipt,
      },
    ];
    await writeJson(loopPath, loop);

    const result = await execa(
      tsxPath,
      [cliPath, 'loop', 'scorecard', '--id', created.loop.id, '--json'],
      { cwd: dir },
    );
    const scorecard = JSON.parse(result.stdout);

    expect(scorecard.decision).toBe('ready');
    expect(scorecard.readiness.status).toBe('ready');
    expect(scorecard.reasons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'ready-gates-passed' }),
        expect.objectContaining({ code: 'iteration-budget-exhausted' }),
      ]),
    );
  });

  test('keeps scorecard read-only by not executing configured runners', async () => {
    const dir = await createLoopFixture();
    await writeFile(
      path.join(dir, 'src/runner.mjs'),
      [
        "import { writeFileSync } from 'node:fs';",
        "writeFileSync('runner-proof.txt', 'runner executed\\n');",
        '',
      ].join('\n'),
    );
    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'Read-only scorecard',
        '--runner-command',
        'node src/runner.mjs',
        '--json',
      ],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);

    const result = await execa(
      tsxPath,
      [cliPath, 'loop', 'scorecard', '--id', created.loop.id, '--redact-paths'],
      { cwd: dir },
    );

    expect(result.stdout).toContain('# AgentLoopKit Loop Scorecard');
    expect(result.stdout).toContain('- Runner executed: `false`');
    await expect(readFile(path.join(dir, 'runner-proof.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  test('routes scope drift to human review before another loop iteration', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'create', '--goal', 'Narrow docs loop', '--json'],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    await writeFile(path.join(dir, 'package.json'), '{"name":"drift"}\n');

    const result = await execa(
      tsxPath,
      [cliPath, 'loop', 'scorecard', '--id', created.loop.id, '--json'],
      { cwd: dir },
    );
    const scorecard = JSON.parse(result.stdout);

    expect(scorecard.decision).toBe('ask-human');
    expect(scorecard.reasons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'ready-scope-drift',
          severity: 'blocking',
        }),
      ]),
    );
    expect(scorecard.context.unexplainedChangedFiles).toBeGreaterThan(0);
  });

  test('prints a loop report with token ledger and next action', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'create', '--goal', 'Review docs drift', '--json'],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    await execa(tsxPath, [cliPath, 'loop', 'tick', '--id', created.loop.id], { cwd: dir });

    const reportResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'report', '--id', created.loop.id, '--redact-paths'],
      { cwd: dir },
    );

    expect(reportResult.stdout).toContain('# AgentLoopKit Loop Report');
    expect(reportResult.stdout).toContain('## Token Ledger');
    expect(reportResult.stdout).toContain('AgentLoopKit overhead');
    expect(reportResult.stdout).toContain('## Iterations');
    expect(reportResult.stdout).toContain('## Next Action');
    expect(reportResult.stdout).not.toContain(dir);
  });

  test('rejects path traversal loop identifiers', async () => {
    const dir = await createLoopFixture();

    const result = await execa(
      tsxPath,
      [cliPath, 'loop', 'status', '--id', '../escape', '--json'],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: 'LOOP_PATH_INVALID',
    });
  });

  test('flags edits to forbidden files generated by loop create', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'create', '--goal', 'Guard forbidden loop paths', '--json'],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    await mkdir(path.join(dir, '.github/workflows'), { recursive: true });
    await writeFile(path.join(dir, '.github/workflows/ci.yml'), 'name: ci\n');
    await writeFile(path.join(dir, 'package.json'), '{"name":"demo"}\n');

    const scorecardResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'scorecard', '--id', created.loop.id, '--json'],
      { cwd: dir },
    );
    const scorecard = JSON.parse(scorecardResult.stdout);
    expect(scorecard.context.forbiddenChangedFiles).toBe(2);
    expect(scorecard.reasons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'ready-forbidden-files',
          severity: 'blocking',
        }),
      ]),
    );
  });

  test('blocks Windows executable extensions and backslash paths in runner denylist', async () => {
    const dir = await createLoopFixture();
    const blockedCommands = [
      'git.exe push origin main',
      'npm.cmd publish',
      'pnpm.bat version patch',
      'rm.exe -rf .',
      'C:/Windows/System32/cmd.exe /c dir',
      "'C:\\Windows\\System32\\powershell.exe' -Command Get-Date",
    ];

    for (const runnerCommand of blockedCommands) {
      const result = await execa(
        tsxPath,
        [
          cliPath,
          'loop',
          'create',
          '--goal',
          'Blocked Windows runner',
          '--runner-command',
          runnerCommand,
          '--json',
        ],
        { cwd: dir, reject: false },
      );
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).error).toMatchObject({
        code: 'LOOP_RUNNER_COMMAND_BLOCKED',
      });
    }
  });

  test('blocks wrapper launchers, alternate shells, and global-flag subcommand bypasses', async () => {
    const blockedCommands = [
      'git -C . push origin main',
      'git --no-pager reset --hard',
      'npm --prefix . publish',
      'pnpm --dir . version patch',
      'docker --context default push img',
      'gh --repo o/r release create v1',
      'env sh -c "echo hi"',
      'dash -c "echo hi"',
      'sudo node runner.mjs',
      'timeout 10 node runner.mjs',
      'ksh -c "echo hi"',
      'cscript script.vbs',
    ];

    for (const runnerCommand of blockedCommands) {
      expect(() => parseLoopRunnerCommand(runnerCommand)).toThrow(/blocked/i);
    }

    expect(parseLoopRunnerCommand('git -C . status')).toEqual(['git', '-C', '.', 'status']);
    expect(parseLoopRunnerCommand('pnpm --dir . test')).toEqual(['pnpm', '--dir', '.', 'test']);
  });

  test('preserves Windows backslash paths in parseLoopRunnerCommand', () => {
    expect(parseLoopRunnerCommand('C:\\tools\\runner.exe scripts\\run.mjs')).toEqual([
      'C:\\tools\\runner.exe',
      'scripts\\run.mjs',
    ]);
    expect(parseLoopRunnerCommand('node "scripts\\run.mjs" --msg "hello \\"world\\""')).toEqual([
      'node',
      'scripts\\run.mjs',
      '--msg',
      'hello "world"',
    ]);
  });

  test('returns clean JSON error envelope for invalid numeric loop create options', async () => {
    const dir = await createLoopFixture();

    const result = await execa(
      tsxPath,
      [cliPath, 'loop', 'create', '--goal', 'Bad budget', '--budget-tokens', 'abc', '--json'],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: 'LOOP_NUMERIC_OPTION_INVALID',
    });
  });

  test('does not contradict package.json in release-readiness preset, allocates unique same-minute loop ids, and skips stray loop directories', async () => {
    const dir = await createLoopFixture();

    const presetResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'create', '--preset', 'release-readiness', '--json'],
      { cwd: dir },
    );
    const first = JSON.parse(presetResult.stdout);
    const taskMarkdown = await readFile(path.join(dir, first.loop.task.nativeTaskPath), 'utf8');
    const forbiddenSection =
      taskMarkdown.split('## Files or Areas Not to Touch')[1]?.split('## ')[0] ?? '';

    expect(forbiddenSection).toContain('- .github/workflows/');
    expect(forbiddenSection).not.toContain('- package.json');

    const secondResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'create', '--preset', 'release-readiness', '--json'],
      { cwd: dir },
    );
    const second = JSON.parse(secondResult.stdout);
    expect(second.loop.id).not.toBe(first.loop.id);
    if (second.loop.id.startsWith(first.loop.id)) {
      expect(second.loop.id).toBe(`${first.loop.id}-2`);
    }

    // Create a lexicographically newer stray directory without loop.json
    await mkdir(path.join(dir, '.agentloop/loops/9999-99-99-stray-dir'), { recursive: true });

    const statusResult = await execa(tsxPath, [cliPath, 'loop', 'status', '--json'], { cwd: dir });
    const status = JSON.parse(statusResult.stdout);
    expect(status.loop.id).toBe(second.loop.id);
  });

  test('scorecard returns ask-human on failed verification matching loop tick', async () => {
    const dir = await createLoopFixture();
    const createResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'create', '--goal', 'Failed verification loop', '--json'],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    await writeFile(
      path.join(dir, '.agentloop/reports/2026-06-28-12-00-verification-report.md'),
      '# Verification Report\n\n- Overall status: fail\n',
    );

    const scorecardResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'scorecard', '--id', created.loop.id, '--json'],
      { cwd: dir },
    );
    const scorecard = JSON.parse(scorecardResult.stdout);
    expect(scorecard.decision).toBe('ask-human');
    expect(scorecard.reasons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'ready-verification',
          severity: 'blocking',
        }),
      ]),
    );

    const tickResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'tick', '--id', created.loop.id, '--json'],
      { cwd: dir },
    );
    const tick = JSON.parse(tickResult.stdout);
    expect(tick.iteration.decision).toBe('ask-human');
    expect(tick.loop.status).toBe('blocked');
  });

  test('rejects active loop with exhausted iteration or token budget without executing runner', async () => {
    const dir = await createLoopFixture();
    await writeFile(
      path.join(dir, 'src/runner.mjs'),
      [
        "import { appendFileSync } from 'node:fs';",
        "appendFileSync('src/runner-count.txt', 'run\\n');",
        '',
      ].join('\n'),
    );
    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'Exhausted bounds loop',
        '--max-iterations',
        '1',
        '--budget-tokens',
        '1000',
        '--runner-command',
        'node src/runner.mjs',
        '--json',
      ],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);
    const loopPath = path.join(dir, created.loop.path);
    const baseLoop = JSON.parse(await readFile(loopPath, 'utf8'));

    // Case 1: status stays active, iterations.length === budget.maxIterations
    await writeJson(loopPath, {
      ...baseLoop,
      status: 'active',
      iterations: [
        {
          index: 1,
          createdAt: '2026-06-28T12:00:00.000Z',
          readinessStatus: 'blocked',
          decision: 'continue',
          nextAction: 'agentloop verify',
          contextHandles: [],
          tokenReceipt: baseLoop.latestTokenReceipt,
        },
      ],
    });
    const iterResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'run', '--id', created.loop.id, '--json'],
      { cwd: dir, reject: false },
    );
    expect(iterResult.exitCode).toBe(1);
    expect(JSON.parse(iterResult.stdout).error).toMatchObject({
      code: 'LOOP_TERMINAL',
    });
    await expect(readFile(path.join(dir, 'src/runner-count.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });

    // Case 2: status stays active, usedEstimatedTokens === maxEstimatedTokens
    await writeJson(loopPath, {
      ...baseLoop,
      status: 'active',
      iterations: [],
      budget: {
        ...baseLoop.budget,
        usedEstimatedTokens: baseLoop.budget.maxEstimatedTokens,
      },
    });
    const tokenResult = await execa(
      tsxPath,
      [cliPath, 'loop', 'run', '--id', created.loop.id, '--json'],
      { cwd: dir, reject: false },
    );
    expect(tokenResult.exitCode).toBe(1);
    expect(JSON.parse(tokenResult.stdout).error).toMatchObject({
      code: 'LOOP_TERMINAL',
    });
    await expect(readFile(path.join(dir, 'src/runner-count.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  test('halts early when consecutive passing no-op runs make no progress', async () => {
    const dir = await createLoopFixture();
    await writeFile(path.join(dir, 'src/runner.mjs'), "console.log('noop');\n");
    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'loop',
        'create',
        '--goal',
        'No-op stuck loop',
        '--max-iterations',
        '5',
        '--runner-command',
        'node src/runner.mjs',
        '--json',
      ],
      { cwd: dir },
    );
    const created = JSON.parse(createResult.stdout);

    const firstRun = JSON.parse(
      (await execa(tsxPath, [cliPath, 'loop', 'run', '--id', created.loop.id, '--json'], { cwd: dir }))
        .stdout,
    );
    expect(firstRun.iteration.decision).toBe('continue');
    expect(firstRun.loop.status).toBe('active');

    const secondRun = JSON.parse(
      (await execa(tsxPath, [cliPath, 'loop', 'run', '--id', created.loop.id, '--json'], { cwd: dir }))
        .stdout,
    );
    expect(secondRun.iteration.index).toBe(2);
    expect(secondRun.iteration.decision).toBe('ask-human');
    expect(secondRun.loop.status).toBe('blocked');
    expect(secondRun.loop.stopReason).toContain('no progress across consecutive iterations');
    expect(secondRun.loop.iterations).toHaveLength(2);

    // Also verify scorecard flags an active loop with 2+ identical trailing continue iterations
    const loopPath = path.join(dir, created.loop.path);
    const activeStuckLoop = JSON.parse(await readFile(loopPath, 'utf8'));
    activeStuckLoop.status = 'active';
    delete activeStuckLoop.stopReason;
    activeStuckLoop.iterations[1].decision = 'continue';
    delete activeStuckLoop.iterations[1].stopReason;
    await writeJson(loopPath, activeStuckLoop);

    const scorecard = JSON.parse(
      (
        await execa(tsxPath, [cliPath, 'loop', 'scorecard', '--id', created.loop.id, '--json'], {
          cwd: dir,
        })
      ).stdout,
    );
    expect(scorecard.decision).toBe('ask-human');
    expect(scorecard.reasons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'loop-no-progress',
          severity: 'blocking',
        }),
      ]),
    );
  });

  test('executeLoopRunner surfaces spawn error message when executable does not exist', async () => {
    const dir = await createLoopFixture();
    const execution = await executeLoopRunner({
      cwd: dir,
      runner: {
        name: 'missing-bin',
        command: 'agentloop-definitely-missing-runner-binary --flag',
        timeoutMs: 5000,
        maxOutputChars: 4000,
        shell: false,
      },
    });

    expect(execution.status).toBe('failed');
    expect(execution.exitCode).toBe(1);
    expect(execution.outputExcerpt.length).toBeGreaterThan(0);
    expect(execution.outputExcerpt).toMatch(/ENOENT|EPERM|EACCES/i);
  });
});
