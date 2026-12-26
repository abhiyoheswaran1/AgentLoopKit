import path from 'node:path';
import { mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { execa } from 'execa';
import { afterEach, describe, expect, test } from 'vitest';
import { createDefaultConfig } from '../src/core/config.js';
import { buildEvidenceMap } from '../src/core/evidence-map.js';
import { initializeAgentLoop } from '../src/core/init.js';
import {
  createTaskFromProjScan,
  evaluateAgentFlightResult,
  type AgentFlightResultV1,
  type ProjScanAssessmentV1,
} from '../src/index.js';
import { CLI_PROCESS_TIMEOUT_MS, makeTempDir, removeTempDir, writeJson } from './helpers.js';

const cliPath = path.resolve('src/cli/index.ts');
const tsxPath = path.resolve('node_modules/.bin/tsx');
const projscanFixturePath = path.resolve('test/fixtures/baseframe/projscan-assessment.json');
const agentflightFixturePath = path.resolve('test/fixtures/baseframe/agentflight-result.json');
const taskId = 'auth-password-reset-20260626-01';

let tempDirs: string[] = [];

async function readFixture<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, 'utf8')) as T;
}

async function createBaseframeRepo() {
  const dir = await makeTempDir();
  tempDirs.push(dir);
  await writeJson(
    path.join(dir, 'agentloop.config.json'),
    createDefaultConfig({ name: 'demo', type: 'typescript-package', packageManager: 'pnpm' }),
  );
  await mkdir(path.join(dir, '.baseframe/evidence', taskId), { recursive: true });
  return dir;
}

async function writeAssessment(
  dir: string,
  assessment: ProjScanAssessmentV1,
  assessmentTaskId = assessment.taskId,
) {
  const assessmentPath = path.join(
    dir,
    '.baseframe/evidence',
    assessmentTaskId,
    'projscan-assessment.json',
  );
  await writeJson(assessmentPath, assessment);
  return assessmentPath;
}

async function writeAgentFlightResult(
  dir: string,
  result: AgentFlightResultV1,
  resultTaskId = result.taskId,
) {
  const resultPath = path.join(
    dir,
    '.baseframe/evidence',
    resultTaskId,
    'agentflight-result.json',
  );
  await writeJson(resultPath, result);
  return resultPath;
}

describe('Baseframe Suite Integration v1', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.map(removeTempDir));
    tempDirs = [];
  });

  test('creates a native task and stable task contract from a valid ProjScan assessment', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    await writeJson(path.join(dir, 'agentloop.config.json'), config);
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await writeJson(path.join(dir, '.baseframe/agent-workflow.json'), {
      schemaVersion: '1.0',
      taskId,
      intent: assessment.intent,
      createdAt: '2026-06-26T08:00:00.000Z',
      updatedAt: '2026-06-26T08:00:00.000Z',
      tools: {
        projscan: {
          status: 'completed',
          assessmentPath: '.baseframe/evidence/auth-password-reset-20260626-01/projscan-assessment.json',
          version: '0.7.0'
        },
        agentflight: {
          status: 'created',
          resultPath: '.baseframe/evidence/auth-password-reset-20260626-01/agentflight-result.json',
          version: '0.5.0'
        }
      }
    });

    const contract = await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      title: 'Implement password reset',
      allowedPaths: ['docs/auth.md'],
      acceptanceCriteria: ['Reset tokens expire', 'Reset tokens cannot be reused'],
      now: '2026-06-26T09:30:00.000Z',
    });

    expect(contract).toMatchObject({
      schemaVersion: '1.0',
      kind: 'agentloopkit-task',
      producer: {
        name: 'agentloopkit',
        version: expect.any(String),
      },
      taskId,
      intent: 'Implement password reset',
      title: 'Implement password reset',
      createdAt: '2026-06-26T09:30:00.000Z',
      sourceAssessment: {
        path: '.baseframe/evidence/auth-password-reset-20260626-01/projscan-assessment.json',
        producerVersion: '0.7.0',
        verdict: 'caution',
      },
      scope: {
        allowedPaths: ['src/auth/**', 'tests/auth/**', 'docs/auth.md'],
        reviewFirst: [
          {
            path: 'src/auth/password-reset.ts',
            reasons: ['Review token expiry and one-time-use handling.'],
          },
        ],
        excludedPaths: [],
      },
      acceptanceCriteria: [
        { id: 'AC-1', text: 'Reset tokens expire', status: 'pending' },
        { id: 'AC-2', text: 'Reset tokens cannot be reused', status: 'pending' },
      ],
      verificationGates: [
        {
          id: 'VG-1',
          command: 'pnpm test -- tests/auth/password-reset.test.ts',
          reason: 'Covers reset token behavior.',
          required: true,
          status: 'pending',
        },
        {
          id: 'VG-2',
          command: 'pnpm lint',
          reason: 'Keeps changed auth code lint-clean.',
          required: false,
          status: 'pending',
        },
      ],
      risks: expect.arrayContaining([
        {
          id: 'PS-WARN-1',
          severity: 'warning',
          message: 'Reset token handling is security-sensitive.',
          files: ['src/auth/password-reset.ts'],
        },
      ]),
      status: 'active',
      nativeTaskPath: expect.stringMatching(/^\.agentloop\/tasks\/.+\.md$/),
    });

    const contractPath = path.join(
      dir,
      '.baseframe/evidence/auth-password-reset-20260626-01/agentloopkit-task.json',
    );
    await expect(readFile(contractPath, 'utf8')).resolves.toContain('"kind": "agentloopkit-task"');
    const nativeTask = await readFile(path.join(dir, contract.nativeTaskPath as string), 'utf8');
    expect(nativeTask).toContain('# Implement password reset');
    expect(nativeTask).toContain('- src/auth/**');
    expect(nativeTask).toContain('- Reset tokens expire');
    expect(nativeTask).toContain('- pnpm test -- tests/auth/password-reset.test.ts');
    expect(nativeTask).toContain('Reset token handling is security-sensitive.');

    const workflow = JSON.parse(
      await readFile(path.join(dir, '.baseframe/agent-workflow.json'), 'utf8'),
    );
    expect(workflow.tools.projscan).toEqual({
      status: 'completed',
      assessmentPath: '.baseframe/evidence/auth-password-reset-20260626-01/projscan-assessment.json',
      version: '0.7.0',
    });
    expect(workflow.tools.agentflight).toEqual({
      status: 'created',
      resultPath: '.baseframe/evidence/auth-password-reset-20260626-01/agentflight-result.json',
      version: '0.5.0',
    });
    expect(workflow.tools.agentloopkit).toEqual({
      status: 'completed',
      taskPath: '.baseframe/evidence/auth-password-reset-20260626-01/agentloopkit-task.json',
      version: expect.any(String),
    });
    expect(workflow.createdAt).toBe('2026-06-26T08:00:00.000Z');
    expect(workflow.updatedAt).toBe('2026-06-26T09:30:00.000Z');
  });

  test('CLI import creates explicit unknown acceptance criteria when humans did not provide them', async () => {
    const dir = await createBaseframeRepo();
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);

    const result = await execa(
      tsxPath,
      [cliPath, 'create-task', '--from-projscan', assessmentPath, '--json'],
      { cwd: dir },
    );

    const output = JSON.parse(result.stdout);
    expect(output.baseframeTask.status).toBe('draft');
    expect(output.baseframeTask.acceptanceCriteria).toEqual([
      {
        id: 'AC-1',
        text: 'Human must define task-specific acceptance criteria before implementation is marked ready.',
        status: 'unknown',
      },
    ]);
    expect(output.warnings).toEqual([
      {
        code: 'BASEFRAME_ACCEPTANCE_CRITERIA_REQUIRED',
        message:
          'ProjScan assessments do not provide complete acceptance criteria. Add human acceptance criteria before treating this task as ready.',
      },
    ]);
    await expect(
      readFile(
        path.join(
          dir,
          '.baseframe/evidence/auth-password-reset-20260626-01/agentloopkit-task.json',
        ),
        'utf8',
      ),
    ).resolves.toContain('Human must define task-specific acceptance criteria');
  });

  test('rejects malformed ProjScan assessments without writing task artifacts', async () => {
    const dir = await createBaseframeRepo();
    const assessment = {
      ...(await readFixture<ProjScanAssessmentV1>(projscanFixturePath)),
      schemaVersion: '2.0',
    };
    const assessmentPath = await writeAssessment(dir, assessment as ProjScanAssessmentV1);

    const result = await execa(
      tsxPath,
      [cliPath, 'create-task', '--from-projscan', assessmentPath, '--json'],
      { cwd: dir, reject: false, timeout: CLI_PROCESS_TIMEOUT_MS },
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'BASEFRAME_INVALID_PROJSCAN_ASSESSMENT',
        message: expect.stringContaining('schemaVersion'),
      },
    });
    await expect(
      stat(path.join(dir, '.baseframe/evidence/auth-password-reset-20260626-01/agentloopkit-task.json')),
    ).rejects.toThrow();
  });

  test('rejects task ID mismatches between the assessment path and artifact body', async () => {
    const dir = await createBaseframeRepo();
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment, 'different-task');

    const result = await execa(
      tsxPath,
      [cliPath, 'create-task', '--from-projscan', assessmentPath, '--json'],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'BASEFRAME_TASK_ID_MISMATCH',
        message: expect.stringContaining('different-task'),
      },
    });
  });

  test('rejects unsafe ProjScan task IDs and paths before writing outside the repo', async () => {
    const dir = await createBaseframeRepo();
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const unsafeAssessment = {
      ...assessment,
      impactedAreas: [
        {
          name: 'escape',
          paths: ['../outside.ts'],
          reason: 'This path must be rejected.',
        },
      ],
    };
    const assessmentPath = await writeAssessment(dir, unsafeAssessment);

    await expect(
      createTaskFromProjScan({
        cwd: dir,
        config: createDefaultConfig({ name: 'demo', type: 'typescript-package', packageManager: 'pnpm' }),
        assessmentPath,
      }),
    ).rejects.toMatchObject({
      code: 'BASEFRAME_UNSAFE_PATH',
    });
    await expect(stat(path.join(dir, '..', 'outside.ts'))).rejects.toThrow();
  });

  test('surfaces blocking ProjScan findings in the generated task contract', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    assessment.risks = [
      {
        id: 'PS-BLOCK-1',
        severity: 'blocking',
        category: 'auth',
        message: 'Password reset depends on unresolved token storage design.',
        files: ['src/auth/password-reset.ts'],
      },
    ];
    const assessmentPath = await writeAssessment(dir, assessment);

    const contract = await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      acceptanceCriteria: ['Reset tokens expire'],
    });

    expect(contract.status).toBe('blocked');
    expect(contract.risks).toEqual([
      {
        id: 'PS-BLOCK-1',
        severity: 'blocking',
        message: 'Password reset depends on unresolved token storage design.',
        files: ['src/auth/password-reset.ts'],
      },
    ]);
  });

  test('imports AgentFlight results and marks matching verification gates passed', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      acceptanceCriteria: ['Reset tokens expire'],
    });
    const resultPath = await writeAgentFlightResult(
      dir,
      await readFixture<AgentFlightResultV1>(agentflightFixturePath),
    );

    const result = await evaluateAgentFlightResult({
      cwd: dir,
      taskId,
      resultPath,
    });

    expect(result.gatesPassed).toBe(true);
    expect(result.updatedContract.verificationGates).toEqual([
      expect.objectContaining({ command: 'pnpm test -- tests/auth/password-reset.test.ts', status: 'passed' }),
      expect.objectContaining({ command: 'pnpm lint', status: 'passed' }),
    ]);
    const contractOnDisk = JSON.parse(
      await readFile(
        path.join(dir, '.baseframe/evidence/auth-password-reset-20260626-01/agentloopkit-task.json'),
        'utf8',
      ),
    );
    expect(contractOnDisk.verificationGates[0].status).toBe('passed');
  });

  test('fails AgentFlight reconciliation when required verification is missing, failed, or incomplete', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      acceptanceCriteria: ['Reset tokens expire'],
    });

    const baseResult = await readFixture<AgentFlightResultV1>(agentflightFixturePath);
    const missingPath = await writeAgentFlightResult(dir, { ...baseResult, verification: [] });
    const missing = await evaluateAgentFlightResult({ cwd: dir, taskId, resultPath: missingPath });
    expect(missing.gatesPassed).toBe(false);
    expect(missing.updatedContract.verificationGates[0].status).toBe('pending');

    const failedPath = await writeAgentFlightResult(dir, {
      ...baseResult,
      verification: [{ command: 'pnpm test -- tests/auth/password-reset.test.ts', status: 'failed', exitCode: 1 }],
    });
    const failed = await evaluateAgentFlightResult({ cwd: dir, taskId, resultPath: failedPath });
    expect(failed.gatesPassed).toBe(false);
    expect(failed.updatedContract.verificationGates[0].status).toBe('failed');

    const incompletePath = await writeAgentFlightResult(dir, {
      ...baseResult,
      verification: [{ command: 'pnpm test -- tests/auth/password-reset.test.ts', status: 'incomplete' }],
    });
    const incomplete = await evaluateAgentFlightResult({
      cwd: dir,
      taskId,
      resultPath: incompletePath,
    });
    expect(incomplete.gatesPassed).toBe(false);
    expect(incomplete.updatedContract.verificationGates[0].status).toBe('pending');
    expect(incomplete.updatedContract.risks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: 'warning',
          message: expect.stringContaining('incomplete verification'),
        }),
      ]),
    );
  });

  test('surfaces AgentFlight scope drift and keeps required gates from passing', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      acceptanceCriteria: ['Reset tokens expire'],
    });
    const agentflight = await readFixture<AgentFlightResultV1>(agentflightFixturePath);
    const resultPath = await writeAgentFlightResult(dir, {
      ...agentflight,
      scopeDrift: [{ path: 'src/billing.ts', reason: 'Changed outside auth scope.' }],
    });

    const result = await evaluateAgentFlightResult({ cwd: dir, taskId, resultPath });

    expect(result.gatesPassed).toBe(false);
    expect(result.updatedContract.risks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'AF-SCOPE-1',
          severity: 'blocking',
          message: 'Scope drift: src/billing.ts - Changed outside auth scope.',
          files: ['src/billing.ts'],
        }),
      ]),
    );
  });

  test('CLI check-gates can reconcile AgentFlight results without changing standalone check-gates', async () => {
    const dir = await createBaseframeRepo();
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await execa(
      tsxPath,
      [
        cliPath,
        'create-task',
        '--from-projscan',
        assessmentPath,
        '--acceptance',
        'Reset tokens expire',
      ],
      { cwd: dir },
    );
    const resultPath = await writeAgentFlightResult(
      dir,
      await readFixture<AgentFlightResultV1>(agentflightFixturePath),
    );

    const baseframeResult = await execa(
      tsxPath,
      [
        cliPath,
        'check-gates',
        '--baseframe-task-id',
        taskId,
        '--from-agentflight',
        resultPath,
        '--json',
      ],
      { cwd: dir },
    );
    expect(JSON.parse(baseframeResult.stdout)).toMatchObject({
      gatesPassed: true,
      updatedContract: {
        taskId,
        verificationGates: [
          { command: 'pnpm test -- tests/auth/password-reset.test.ts', status: 'passed' },
          { command: 'pnpm lint', status: 'passed' },
        ],
      },
    });

    await initializeAgentLoop({ cwd: dir });
    const standaloneResult = await execa(tsxPath, [cliPath, 'check-gates', '--json'], {
      cwd: dir,
      reject: false,
    });
    const standalone = JSON.parse(standaloneResult.stdout);
    expect(standalone).toHaveProperty('gates');
    expect(standalone).not.toHaveProperty('updatedContract');
  });

  test('CLI human mode prints the soft-spot report for --from-projscan; --json mode stays clean', async () => {
    // The baseframe-generated native task always has empty forbidden-files
    // (a by-design scaffold the agent hardens), which guarantees a blocking
    // unbounded-scope soft spot. The report must be visible at creation time
    // in human mode, but --json output must not be polluted by it.
    const humanDir = await createBaseframeRepo();
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const humanAssessmentPath = await writeAssessment(humanDir, assessment);

    const humanResult = await execa(
      tsxPath,
      [cliPath, 'create-task', '--from-projscan', humanAssessmentPath],
      { cwd: humanDir },
    );

    expect(humanResult.stdout).toMatch(/blocking soft spot/i);
    expect(humanResult.stdout).toContain(
      'Run `agentloop harden --resolve <id> --answer "..."` to resolve them.',
    );

    const jsonDir = await createBaseframeRepo();
    const jsonAssessmentPath = await writeAssessment(jsonDir, assessment);

    const jsonResult = await execa(
      tsxPath,
      [cliPath, 'create-task', '--from-projscan', jsonAssessmentPath, '--json'],
      { cwd: jsonDir },
    );

    expect(() => JSON.parse(jsonResult.stdout)).not.toThrow();
    expect(jsonResult.stdout).not.toContain('blocking soft spot');
    expect(jsonResult.stdout).not.toContain('agentloop harden --resolve');
  });

  test('check-gates no longer accepts --task for AgentFlight reconciliation', async () => {
    const dir = await createBaseframeRepo();
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await execa(
      tsxPath,
      [
        cliPath,
        'create-task',
        '--from-projscan',
        assessmentPath,
        '--acceptance',
        'Reset tokens expire',
      ],
      { cwd: dir },
    );
    const resultPath = await writeAgentFlightResult(
      dir,
      await readFixture<AgentFlightResultV1>(agentflightFixturePath),
    );

    const result = await execa(
      tsxPath,
      [cliPath, 'check-gates', '--task', taskId, '--from-agentflight', resultPath, '--json'],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('--task');
  });

  test('accepts AgentFlight v1 optional fields (source, summary, gates, proofGaps.relatedFiles, reviewFocus.sources)', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      acceptanceCriteria: ['Reset tokens expire'],
    });
    const baseResult = await readFixture<AgentFlightResultV1>(agentflightFixturePath);
    const richResult: AgentFlightResultV1 = {
      ...baseResult,
      source: {
        projscanAssessmentPath: `.baseframe/evidence/${taskId}/projscan-assessment.json`,
        agentloopkitTaskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`,
      },
      summary: 'All required verification gates passed.',
      gates: [
        {
          gateId: 'VG-1',
          command: 'pnpm test -- tests/auth/password-reset.test.ts',
          status: 'passed',
          verificationRunId: 'run-001',
        },
      ],
      proofGaps: [
        {
          severity: 'info',
          message: 'Optional docs check skipped.',
          relatedFiles: ['docs/auth.md'],
        },
      ],
      reviewFocus: [
        {
          path: 'src/auth/password-reset.ts',
          priority: 'high',
          reasons: ['Review token expiry and one-time-use handling.'],
          sources: ['projscan', 'agentflight'],
        },
      ],
    };
    const resultPath = await writeAgentFlightResult(dir, richResult);

    const evaluated = await evaluateAgentFlightResult({ cwd: dir, taskId, resultPath });
    expect(evaluated.gatesPassed).toBe(true);
    expect(evaluated.updatedContract.status).toBe('active');
  });

  test('rejects unsafe paths inside AgentFlight optional source and proofGaps.relatedFiles', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      acceptanceCriteria: ['Reset tokens expire'],
    });
    const baseResult = await readFixture<AgentFlightResultV1>(agentflightFixturePath);
    const unsafeResultPath = await writeAgentFlightResult(dir, {
      ...baseResult,
      source: {
        projscanAssessmentPath: '../outside/assessment.json',
      },
    });

    await expect(
      evaluateAgentFlightResult({ cwd: dir, taskId, resultPath: unsafeResultPath }),
    ).rejects.toMatchObject({ code: 'BASEFRAME_UNSAFE_PATH' });
  });

  test('updateWorkflowManifest preserves unknown suite tools for same task and resets stale metadata for a new taskId', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await writeJson(path.join(dir, '.baseframe/agent-workflow.json'), {
      schemaVersion: '1.0',
      taskId,
      intent: assessment.intent,
      createdAt: '2026-06-26T08:00:00.000Z',
      updatedAt: '2026-06-26T08:00:00.000Z',
      tools: {
        projscan: {
          status: 'completed',
          assessmentPath: `.baseframe/evidence/${taskId}/projscan-assessment.json`,
          version: '0.7.0',
        },
        agentflight: {
          status: 'completed',
          resultPath: `.baseframe/evidence/${taskId}/agentflight-result.json`,
          version: '0.5.0',
        },
        veris: {
          status: 'completed',
          reportPath: `.baseframe/evidence/${taskId}/veris.json`,
        },
      },
    });

    await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      acceptanceCriteria: ['Reset tokens expire'],
      now: '2026-06-26T09:00:00.000Z',
    });
    const sameTaskManifest = JSON.parse(
      await readFile(path.join(dir, '.baseframe/agent-workflow.json'), 'utf8'),
    );
    expect(sameTaskManifest.createdAt).toBe('2026-06-26T08:00:00.000Z');
    expect(sameTaskManifest.tools.veris).toEqual({
      status: 'completed',
      reportPath: `.baseframe/evidence/${taskId}/veris.json`,
    });
    expect(sameTaskManifest.tools.agentflight).toBeDefined();

    const newTaskId = 'billing-webhook-20260627-02';
    const newAssessment: ProjScanAssessmentV1 = {
      ...assessment,
      taskId: newTaskId,
      intent: 'Add billing webhook signature check',
      producer: { name: 'projscan', version: '0.8.0' },
    };
    const newAssessmentPath = await writeAssessment(dir, newAssessment, newTaskId);

    await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath: newAssessmentPath,
      acceptanceCriteria: ['Invalid webhook signatures are rejected'],
      now: '2026-06-27T10:00:00.000Z',
    });

    const nextManifest = JSON.parse(
      await readFile(path.join(dir, '.baseframe/agent-workflow.json'), 'utf8'),
    );
    expect(nextManifest.taskId).toBe(newTaskId);
    expect(nextManifest.createdAt).toBe('2026-06-27T10:00:00.000Z');
    expect(nextManifest.updatedAt).toBe('2026-06-27T10:00:00.000Z');
    expect(nextManifest.tools.projscan).toEqual({
      status: 'completed',
      assessmentPath: `.baseframe/evidence/${newTaskId}/projscan-assessment.json`,
      version: '0.8.0',
    });
    expect(nextManifest.tools.agentflight).toBeUndefined();
    expect(nextManifest.tools.veris).toBeUndefined();
  });

  test('evaluateAgentFlightResult transitions draft->blocked on failure and blocked->active on recovery without blocking ProjScan risks', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    const created = await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
    });
    expect(created.status).toBe('draft');

    const baseResult = await readFixture<AgentFlightResultV1>(agentflightFixturePath);
    const failedPath = await writeAgentFlightResult(dir, {
      ...baseResult,
      readiness: 'blocked_by_failed_verification',
      verification: [
        { command: 'pnpm test -- tests/auth/password-reset.test.ts', status: 'failed', exitCode: 1 },
      ],
    });
    const afterFailure = await evaluateAgentFlightResult({ cwd: dir, taskId, resultPath: failedPath });
    expect(afterFailure.gatesPassed).toBe(false);
    expect(afterFailure.updatedContract.status).toBe('blocked');

    const passingPath = await writeAgentFlightResult(dir, baseResult);
    const afterRecovery = await evaluateAgentFlightResult({
      cwd: dir,
      taskId,
      resultPath: passingPath,
    });
    expect(afterRecovery.gatesPassed).toBe(true);
    expect(afterRecovery.updatedContract.status).toBe('active');
  });

  test('evaluateAgentFlightResult keeps blocked status when a blocking ProjScan risk remains', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    assessment.risks = [
      {
        id: 'PS-BLOCK-1',
        severity: 'blocking',
        category: 'auth',
        message: 'Unresolved token storage decision.',
      },
    ];
    const assessmentPath = await writeAssessment(dir, assessment);
    const created = await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      acceptanceCriteria: ['Reset tokens expire'],
    });
    expect(created.status).toBe('blocked');

    const passingPath = await writeAgentFlightResult(
      dir,
      await readFixture<AgentFlightResultV1>(agentflightFixturePath),
    );
    const evaluated = await evaluateAgentFlightResult({ cwd: dir, taskId, resultPath: passingPath });
    expect(evaluated.gatesPassed).toBe(true);
    expect(evaluated.updatedContract.status).toBe('blocked');
  });

  test('includes BaseframeArtifactError details in --json error envelopes', async () => {
    const dir = await createBaseframeRepo();
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment, 'different-task');

    const createResult = await execa(
      tsxPath,
      [cliPath, 'create-task', '--from-projscan', assessmentPath, '--json'],
      { cwd: dir, reject: false },
    );
    expect(createResult.exitCode).toBe(1);
    expect(JSON.parse(createResult.stdout)).toMatchObject({
      error: {
        code: 'BASEFRAME_TASK_ID_MISMATCH',
        expectedTaskId: 'different-task',
        actualTaskId: taskId,
      },
    });

    const resultPath = await writeAgentFlightResult(
      dir,
      await readFixture<AgentFlightResultV1>(agentflightFixturePath),
    );
    const gateResult = await execa(
      tsxPath,
      [
        cliPath,
        'check-gates',
        '--baseframe-task-id',
        'other-task',
        '--from-agentflight',
        resultPath,
        '--json',
      ],
      { cwd: dir, reject: false },
    );
    expect(gateResult.exitCode).toBe(1);
    expect(JSON.parse(gateResult.stdout)).toMatchObject({
      error: {
        code: 'BASEFRAME_TASK_ID_MISMATCH',
        expectedTaskId: 'other-task',
        actualTaskId: taskId,
      },
    });
  });

  test('wires --verify-command and --forbidden-file into create-task --from-projscan contracts', async () => {
    const dir = await createBaseframeRepo();
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);

    const createResult = await execa(
      tsxPath,
      [
        cliPath,
        'create-task',
        '--from-projscan',
        assessmentPath,
        '--acceptance',
        'Reset tests pass with exit code 0',
        '--forbidden-file',
        'package-lock.json',
        '--verify-command',
        'npm run typecheck',
        '--verify-command',
        'npm test',
        '--json',
      ],
      { cwd: dir },
    );
    const payload = JSON.parse(createResult.stdout);
    expect(payload.baseframeTask.scope.excludedPaths).toEqual(['package-lock.json']);
    expect(payload.baseframeTask.verificationGates).toEqual([
      expect.objectContaining({ command: 'npm run typecheck', required: true }),
      expect.objectContaining({ command: 'npm test', required: true }),
      expect.objectContaining({
        command: 'pnpm test -- tests/auth/password-reset.test.ts',
        required: false,
      }),
      expect.objectContaining({ command: 'pnpm lint', required: false }),
    ]);
    expect(payload.task.markdown).toContain('package-lock.json');
  });

  test('returns a JSON error envelope when --from-projscan file does not exist', async () => {
    const dir = await createBaseframeRepo();
    const missingAssessmentPath = `.baseframe/evidence/${taskId}/projscan-assessment.json`;

    const result = await execa(
      tsxPath,
      [cliPath, 'create-task', '--from-projscan', missingAssessmentPath, '--json'],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: 'BASEFRAME_INVALID_PROJSCAN_ASSESSMENT',
      reason: 'not-found',
    });
  });

  test('reconciles result.gates alongside result.verification for required gates', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      acceptanceCriteria: ['Reset tokens expire'],
    });
    const baseResult = await readFixture<AgentFlightResultV1>(agentflightFixturePath);

    // result.gates reports 'failed' while result.verification is empty.
    const gateFailedPath = await writeAgentFlightResult(dir, {
      ...baseResult,
      verification: [],
      gates: [
        {
          gateId: 'VG-1',
          command: 'pnpm test -- tests/auth/password-reset.test.ts',
          status: 'failed',
        },
      ],
    });
    const gateFailed = await evaluateAgentFlightResult({
      cwd: dir,
      taskId,
      resultPath: gateFailedPath,
    });
    expect(gateFailed.gatesPassed).toBe(false);
    expect(gateFailed.updatedContract.verificationGates[0].status).toBe('failed');
    expect(gateFailed.updatedContract.risks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'AF-GATE-FAILED-VG-1', severity: 'blocking' }),
      ]),
    );

    // result.gates reports 'incomplete' contradicting a 'passed' verification entry.
    const gateIncompletePath = await writeAgentFlightResult(dir, {
      ...baseResult,
      gates: [
        {
          gateId: 'VG-1',
          command: 'pnpm test -- tests/auth/password-reset.test.ts',
          status: 'incomplete',
        },
      ],
    });
    const gateIncomplete = await evaluateAgentFlightResult({
      cwd: dir,
      taskId,
      resultPath: gateIncompletePath,
    });
    expect(gateIncomplete.gatesPassed).toBe(false);
    expect(gateIncomplete.updatedContract.verificationGates[0].status).toBe('pending');
    expect(gateIncomplete.updatedContract.risks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'AF-GATE-PENDING-VG-1', severity: 'warning' }),
      ]),
    );

    // result.gates reports 'skipped' for a required gate contradicting a 'passed' verification entry.
    const gateSkippedPath = await writeAgentFlightResult(dir, {
      ...baseResult,
      gates: [
        {
          gateId: 'VG-1',
          command: 'pnpm test -- tests/auth/password-reset.test.ts',
          status: 'skipped',
        },
      ],
    });
    const gateSkipped = await evaluateAgentFlightResult({
      cwd: dir,
      taskId,
      resultPath: gateSkippedPath,
    });
    expect(gateSkipped.gatesPassed).toBe(false);
    expect(gateSkipped.updatedContract.verificationGates[0].status).toBe('skipped');
    expect(gateSkipped.updatedContract.risks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'AF-GATE-SKIPPED-VG-1', severity: 'warning' }),
      ]),
    );
  });

  test('emits a warning risk for failed optional gates without blocking gatesPassed', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      acceptanceCriteria: ['Reset tokens expire'],
    });
    const baseResult = await readFixture<AgentFlightResultV1>(agentflightFixturePath);

    // Optional gate (VG-2: pnpm lint) failed via result.verification.
    const verifFailedPath = await writeAgentFlightResult(dir, {
      ...baseResult,
      verification: [
        { command: 'pnpm test -- tests/auth/password-reset.test.ts', status: 'passed', exitCode: 0 },
        { command: 'pnpm lint', status: 'failed', exitCode: 1 },
      ],
    });
    const verifFailed = await evaluateAgentFlightResult({
      cwd: dir,
      taskId,
      resultPath: verifFailedPath,
    });
    expect(verifFailed.gatesPassed).toBe(true);
    expect(verifFailed.updatedContract.verificationGates[1].status).toBe('failed');
    expect(verifFailed.updatedContract.risks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'AF-GATE-FAILED-VG-2',
          severity: 'warning',
          message: expect.stringContaining('optional verification'),
        }),
      ]),
    );

    // Optional gate failed via result.gates while result.verification reported passed.
    const gateFailedPath = await writeAgentFlightResult(dir, {
      ...baseResult,
      gates: [
        {
          gateId: 'VG-2',
          command: 'pnpm lint',
          status: 'failed',
        },
      ],
    });
    const gateFailed = await evaluateAgentFlightResult({
      cwd: dir,
      taskId,
      resultPath: gateFailedPath,
    });
    expect(gateFailed.gatesPassed).toBe(true);
    expect(gateFailed.updatedContract.verificationGates[1].status).toBe('failed');
    expect(gateFailed.updatedContract.risks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'AF-GATE-FAILED-VG-2',
          severity: 'warning',
        }),
      ]),
    );
  });

  test('rejects symlinked .baseframe/agent-workflow.json and symlinked .baseframe pointing outside the repo', async () => {
    const dir = await createBaseframeRepo();
    const outsideDir = await makeTempDir();
    tempDirs.push(outsideDir);
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    const outsideManifestPath = path.join(outsideDir, 'agent-workflow.json');
    await writeFile(outsideManifestPath, '{"sentinel": true}\n');
    await symlink(outsideManifestPath, path.join(dir, '.baseframe/agent-workflow.json'));

    await expect(
      createTaskFromProjScan({
        cwd: dir,
        config,
        assessmentPath,
        acceptanceCriteria: ['Reset tokens expire'],
      }),
    ).rejects.toMatchObject({ code: 'BASEFRAME_UNSAFE_PATH' });
    expect(await readFile(outsideManifestPath, 'utf8')).toBe('{"sentinel": true}\n');
    await expect(stat(path.join(dir, '.agentloop/tasks'))).rejects.toThrow();
    await expect(stat(path.join(dir, '.agentloop/state.json'))).rejects.toThrow();

    // Symlinked .baseframe directory pointing outside the repo
    const symlinkRepoDir = await makeTempDir();
    tempDirs.push(symlinkRepoDir);
    await writeJson(path.join(symlinkRepoDir, 'agentloop.config.json'), config);
    const outsideBaseframe = path.join(outsideDir, 'ext-baseframe');
    await mkdir(path.join(outsideBaseframe, 'evidence', taskId), { recursive: true });
    await writeJson(
      path.join(outsideBaseframe, 'evidence', taskId, 'projscan-assessment.json'),
      assessment,
    );
    await symlink(outsideBaseframe, path.join(symlinkRepoDir, '.baseframe'));

    await expect(
      createTaskFromProjScan({
        cwd: symlinkRepoDir,
        config,
        assessmentPath: `.baseframe/evidence/${taskId}/projscan-assessment.json`,
        acceptanceCriteria: ['Reset tokens expire'],
      }),
    ).rejects.toMatchObject({ code: 'BASEFRAME_UNSAFE_PATH' });
    await expect(
      stat(path.join(outsideBaseframe, 'evidence', taskId, 'agentloopkit-task.json')),
    ).rejects.toThrow();
  });

  test('fails on corrupt .baseframe/agent-workflow.json without mutating .agentloop/ or writing agentloopkit-task.json', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await writeFile(path.join(dir, '.baseframe/agent-workflow.json'), '{not valid json');

    await expect(
      createTaskFromProjScan({
        cwd: dir,
        config,
        assessmentPath,
        acceptanceCriteria: ['Reset tokens expire'],
      }),
    ).rejects.toMatchObject({
      code: 'BASEFRAME_INVALID_WORKFLOW_MANIFEST',
      details: { reason: 'invalid-json' },
    });
    await expect(stat(path.join(dir, '.agentloop/tasks'))).rejects.toThrow();
    await expect(stat(path.join(dir, '.agentloop/state.json'))).rejects.toThrow();
    await expect(
      stat(path.join(dir, '.baseframe/evidence', taskId, 'agentloopkit-task.json')),
    ).rejects.toThrow();
  });

  test('rejects task ID mismatch in existing agentloopkit-task.json before mutating .agentloop/', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      acceptanceCriteria: ['Reset tokens expire'],
    });
    const contractPath = path.join(dir, '.baseframe/evidence', taskId, 'agentloopkit-task.json');
    const contract = JSON.parse(await readFile(contractPath, 'utf8'));

    const secondDir = await createBaseframeRepo();
    const secondAssessmentPath = await writeAssessment(secondDir, assessment);
    await writeJson(
      path.join(secondDir, '.baseframe/evidence', taskId, 'agentloopkit-task.json'),
      { ...contract, taskId: 'other-task-id' },
    );

    await expect(
      createTaskFromProjScan({
        cwd: secondDir,
        config,
        assessmentPath: secondAssessmentPath,
        acceptanceCriteria: ['Reset tokens expire'],
      }),
    ).rejects.toMatchObject({ code: 'BASEFRAME_TASK_ID_MISMATCH' });
    await expect(stat(path.join(secondDir, '.agentloop/tasks'))).rejects.toThrow();
    await expect(stat(path.join(secondDir, '.agentloop/state.json'))).rejects.toThrow();
  });

  test('maps Baseframe glob allowedPaths and excludedPaths correctly in buildEvidenceMap', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);

    await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      allowedPaths: ['src/auth/**'],
      excludedPaths: ['src/billing/**'],
      acceptanceCriteria: ['Reset tokens expire'],
    });

    const map = await buildEvidenceMap({
      cwd: dir,
      config,
      changedFiles: [
        { status: 'M', path: 'src/auth/password-reset.ts' },
        { status: 'M', path: 'src/billing/charge.ts' },
      ],
    });

    expect(map.files.find((file) => file.path === 'src/auth/password-reset.ts')).toMatchObject({
      coveredByTask: true,
      forbiddenByTask: false,
      unexplained: false,
    });
    expect(map.files.find((file) => file.path === 'src/billing/charge.ts')).toMatchObject({
      forbiddenByTask: true,
      unexplained: true,
    });
  });

  test('filters whitespace-only suggestedChecks commands and deduplicates duplicate gates', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    assessment.suggestedChecks = [
      { command: '   ', reason: 'Blank command should be ignored.', required: true },
      { command: 'pnpm lint', reason: 'Optional first occurrence.', required: false },
      { command: '  pnpm lint  ', reason: 'Required duplicate occurrence.', required: true },
      { command: 'pnpm test', reason: 'Runs tests.', required: true },
    ];
    const assessmentPath = await writeAssessment(dir, assessment);

    const contract = await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      acceptanceCriteria: ['Reset tokens expire'],
    });
    expect(contract.verificationGates).toEqual([
      {
        id: 'VG-1',
        command: 'pnpm lint',
        reason: 'Optional first occurrence.',
        required: true,
        status: 'pending',
      },
      {
        id: 'VG-2',
        command: 'pnpm test',
        reason: 'Runs tests.',
        required: true,
        status: 'pending',
      },
    ]);

    // Also verify whitespace-only suggestedChecks are skipped when explicit verificationCommands are given.
    const explicitContract = await createTaskFromProjScan({
      cwd: dir,
      config,
      assessmentPath,
      acceptanceCriteria: ['Reset tokens expire'],
      verificationCommands: ['npm run typecheck'],
    });
    expect(explicitContract.verificationGates.map((gate) => gate.command)).toEqual([
      'npm run typecheck',
      'pnpm lint',
      'pnpm test',
    ]);
  });

  test('rejects corrupt JSON syntax across all .baseframe artifacts and rejects oversized or directory targets', async () => {
    const dir = await createBaseframeRepo();
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'pnpm',
    });

    // Corrupt projscan-assessment.json
    const corruptAssessmentPath = path.join(
      dir,
      '.baseframe/evidence',
      taskId,
      'projscan-assessment.json',
    );
    await writeFile(corruptAssessmentPath, '{corrupt');
    await expect(
      createTaskFromProjScan({ cwd: dir, config, assessmentPath: corruptAssessmentPath }),
    ).rejects.toMatchObject({
      code: 'BASEFRAME_INVALID_PROJSCAN_ASSESSMENT',
      details: { reason: 'invalid-json' },
    });

    // Oversized projscan-assessment.json
    await writeFile(corruptAssessmentPath, 'x'.repeat(1_048_577));
    await expect(
      createTaskFromProjScan({ cwd: dir, config, assessmentPath: corruptAssessmentPath }),
    ).rejects.toMatchObject({
      code: 'BASEFRAME_INVALID_PROJSCAN_ASSESSMENT',
      details: { reason: 'too-large' },
    });

    // Directory target for agent-workflow.json
    const assessment = await readFixture<ProjScanAssessmentV1>(projscanFixturePath);
    const assessmentPath = await writeAssessment(dir, assessment);
    await mkdir(path.join(dir, '.baseframe/agent-workflow.json'), { recursive: true });
    await expect(
      createTaskFromProjScan({ cwd: dir, config, assessmentPath }),
    ).rejects.toMatchObject({
      code: 'BASEFRAME_INVALID_WORKFLOW_MANIFEST',
      details: { reason: 'not-a-file' },
    });

    // Clean repo for corrupt agentloopkit-task.json and agentflight-result.json
    const evalDir = await createBaseframeRepo();
    const validAssessmentPath = await writeAssessment(evalDir, assessment);
    await writeFile(
      path.join(evalDir, '.baseframe/evidence', taskId, 'agentloopkit-task.json'),
      '{corrupt',
    );
    await expect(
      createTaskFromProjScan({ cwd: evalDir, config, assessmentPath: validAssessmentPath }),
    ).rejects.toMatchObject({
      code: 'BASEFRAME_INVALID_AGENTLOOPKIT_TASK',
      details: { reason: 'invalid-json' },
    });

    const corruptResultPath = path.join(
      evalDir,
      '.baseframe/evidence',
      taskId,
      'agentflight-result.json',
    );
    await writeFile(corruptResultPath, '{corrupt');
    await expect(
      evaluateAgentFlightResult({ cwd: evalDir, taskId, resultPath: corruptResultPath }),
    ).rejects.toMatchObject({
      code: 'BASEFRAME_INVALID_AGENTFLIGHT_RESULT',
      details: { reason: 'invalid-json' },
    });
  });
});
