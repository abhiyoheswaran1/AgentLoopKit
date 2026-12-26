import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { execa } from 'execa';
import { afterEach, describe, expect, test } from 'vitest';
import { initializeAgentLoop } from '../src/core/init.js';
import {
  CI_ENV_VARS,
  WORK_HINT_DISABLE_ENV,
  WORK_HINT_LINE,
  WORK_HINT_URL,
  isCiEnvironment,
  isJsonOutputInvocation,
  isWorkHintDisabledByEnv,
  shouldShowWorkHint,
  stripWorkHintFlag,
} from '../src/cli/work-hint.js';
import { makeTempDir, removeTempDir } from './helpers.js';

const cliPath = path.resolve('src/cli/index.ts');
const tsxPath = path.resolve('node_modules/.bin/tsx');

let tempDirs: string[] = [];

function buildCleanCliEnv(overrides: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  const excluded = new Set<string>([...CI_ENV_VARS, WORK_HINT_DISABLE_ENV]);
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !excluded.has(key)) {
      env[key] = value;
    }
  }
  return { ...env, ...overrides };
}

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe('work hint unit logic', () => {
  test('uses the exact static hint line and URL', () => {
    expect(WORK_HINT_URL).toBe('https://www.baseframelabs.com/team');
    expect(WORK_HINT_LINE).toBe(
      'Using this at work? https://www.baseframelabs.com/team (set BASEFRAME_NO_WORK_HINT=1 to hide)',
    );
  });

  test('detects truthy CI environment variables and treats 0/false/empty as false', () => {
    expect(isCiEnvironment({})).toBe(false);

    for (const envVar of CI_ENV_VARS) {
      expect(isCiEnvironment({ [envVar]: 'true' })).toBe(true);
      expect(isCiEnvironment({ [envVar]: '1' })).toBe(true);
      expect(isCiEnvironment({ [envVar]: 'TRUE' })).toBe(true);
      expect(isCiEnvironment({ [envVar]: '0' })).toBe(false);
      expect(isCiEnvironment({ [envVar]: 'false' })).toBe(false);
      expect(isCiEnvironment({ [envVar]: 'FALSE' })).toBe(false);
      expect(isCiEnvironment({ [envVar]: '' })).toBe(false);
    }

    expect(isCiEnvironment({ JENKINS_URL: 'https://jenkins.example.com' })).toBe(true);
    expect(isCiEnvironment({ TF_BUILD: 'True' })).toBe(true);
  });

  test('detects BASEFRAME_NO_WORK_HINT opt-out values', () => {
    expect(isWorkHintDisabledByEnv({})).toBe(false);
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: '' })).toBe(false);
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: '0' })).toBe(false);
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: 'false' })).toBe(false);
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: '1' })).toBe(true);
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: 'true' })).toBe(true);
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: 'TRUE' })).toBe(true);
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: 'yes' })).toBe(true);
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: ' Yes ' })).toBe(true);
  });

  test('strips --no-work-hint before -- without touching positional args after --', () => {
    expect(stripWorkHintFlag(['doctor', '--no-work-hint'])).toEqual({
      args: ['doctor'],
      disabledByFlag: true,
    });
    expect(stripWorkHintFlag(['--no-work-hint', 'status', '--brief'])).toEqual({
      args: ['status', '--brief'],
      disabledByFlag: true,
    });
    expect(stripWorkHintFlag(['doctor', '--', '--no-work-hint'])).toEqual({
      args: ['doctor', '--', '--no-work-hint'],
      disabledByFlag: false,
    });
    expect(stripWorkHintFlag(['doctor'])).toEqual({
      args: ['doctor'],
      disabledByFlag: false,
    });
  });

  test('shows hint only for successful human-readable local runs', () => {
    expect(shouldShowWorkHint({ args: ['doctor'], env: {} })).toBe(true);
    expect(shouldShowWorkHint({ args: ['doctor'], env: {}, exitCode: 0 })).toBe(true);
    expect(shouldShowWorkHint({ args: ['doctor'], env: { CI: '0', GITHUB_ACTIONS: 'false' } })).toBe(
      true,
    );

    // Non-zero exit codes
    expect(shouldShowWorkHint({ args: ['doctor'], env: {}, exitCode: 1 })).toBe(false);
    expect(shouldShowWorkHint({ args: ['doctor'], env: {}, exitCode: 2 })).toBe(false);

    // Opt-out flag and env var
    expect(shouldShowWorkHint({ args: ['doctor', '--no-work-hint'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['doctor'], env: {}, disabledByFlag: true })).toBe(false);
    expect(
      shouldShowWorkHint({ args: ['doctor'], env: { BASEFRAME_NO_WORK_HINT: '1' } }),
    ).toBe(false);
    expect(
      shouldShowWorkHint({ args: ['doctor'], env: { BASEFRAME_NO_WORK_HINT: 'true' } }),
    ).toBe(false);
    expect(
      shouldShowWorkHint({ args: ['doctor'], env: { BASEFRAME_NO_WORK_HINT: 'yes' } }),
    ).toBe(false);

    // CI environments
    expect(shouldShowWorkHint({ args: ['doctor'], env: { CI: 'true' } })).toBe(false);
    expect(shouldShowWorkHint({ args: ['doctor'], env: { GITHUB_ACTIONS: 'true' } })).toBe(false);

    // Machine-readable / non-human invocations
    expect(shouldShowWorkHint({ args: ['doctor', '--json'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['prepare-pr', '--stdout'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['summarize', '--format', 'json'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['summarize', '--format=json'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['handoff', '--format', 'JSON'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['handoff', '--format=JSON'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['summarize', '--format', 'markdown'], env: {} })).toBe(true);
    expect(shouldShowWorkHint({ args: ['mcp-server'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['completion', 'zsh'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['badge'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['version'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['--version'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['-V'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['--help'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['-h'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['doctor', '--help'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['help', 'doctor'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: [], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['policy', 'show', 'security'], env: {} })).toBe(false);
    expect(shouldShowWorkHint({ args: ['task', 'show', '.agentloop/tasks/demo.md'], env: {} })).toBe(
      false,
    );
  });

  test('detects JSON output invocations before --', () => {
    expect(isJsonOutputInvocation(['artifacts', '--json'])).toBe(true);
    expect(isJsonOutputInvocation(['summarize', '--format', 'json'])).toBe(true);
    expect(isJsonOutputInvocation(['handoff', '--format=JSON'])).toBe(true);
    expect(isJsonOutputInvocation(['summarize', '--format', 'markdown'])).toBe(false);
    expect(isJsonOutputInvocation(['artifacts', '--', '--json'])).toBe(false);
    expect(isJsonOutputInvocation(['summarize', '--', '--format=json'])).toBe(false);
  });
});

describe('work hint CLI integration', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.map(removeTempDir));
    tempDirs = [];
  });

  test('appears once locally on a successful human-readable run with CI unset', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await initializeAgentLoop({ cwd: dir });

    const result = await execa(tsxPath, [cliPath, 'doctor'], {
      cwd: dir,
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });

    expect(result.exitCode).toBe(0);
    expect(countOccurrences(result.stdout, WORK_HINT_LINE)).toBe(1);
    expect(result.stderr).toBe('');
  });

  test('never appears when CI=true or GITHUB_ACTIONS=true', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await initializeAgentLoop({ cwd: dir });

    const ciResult = await execa(tsxPath, [cliPath, 'doctor'], {
      cwd: dir,
      env: buildCleanCliEnv({ CI: 'true' }),
      extendEnv: false,
      reject: false,
    });
    const ghaResult = await execa(tsxPath, [cliPath, 'doctor'], {
      cwd: dir,
      env: buildCleanCliEnv({ GITHUB_ACTIONS: 'true' }),
      extendEnv: false,
      reject: false,
    });

    expect(ciResult.exitCode).toBe(0);
    expect(ciResult.stdout).not.toContain(WORK_HINT_LINE);
    expect(ciResult.stderr).not.toContain(WORK_HINT_LINE);

    expect(ghaResult.exitCode).toBe(0);
    expect(ghaResult.stdout).not.toContain(WORK_HINT_LINE);
    expect(ghaResult.stderr).not.toContain(WORK_HINT_LINE);
  });

  test('is hidden when BASEFRAME_NO_WORK_HINT=1 is set', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await initializeAgentLoop({ cwd: dir });

    const result = await execa(tsxPath, [cliPath, 'doctor'], {
      cwd: dir,
      env: buildCleanCliEnv({ BASEFRAME_NO_WORK_HINT: '1' }),
      extendEnv: false,
      reject: false,
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain(WORK_HINT_LINE);
    expect(result.stderr).not.toContain(WORK_HINT_LINE);
  });

  test('is hidden when --no-work-hint is passed before or after the command', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await initializeAgentLoop({ cwd: dir });

    const afterCmd = await execa(tsxPath, [cliPath, 'doctor', '--no-work-hint'], {
      cwd: dir,
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });
    const beforeCmd = await execa(tsxPath, [cliPath, '--no-work-hint', 'doctor'], {
      cwd: dir,
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });

    expect(afterCmd.exitCode).toBe(0);
    expect(afterCmd.stdout).not.toContain(WORK_HINT_LINE);
    expect(afterCmd.stderr).toBe('');

    expect(beforeCmd.exitCode).toBe(0);
    expect(beforeCmd.stdout).not.toContain(WORK_HINT_LINE);
    expect(beforeCmd.stderr).toBe('');
  });

  test('is hidden on --json runs and preserves valid JSON stdout', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await initializeAgentLoop({ cwd: dir });

    const result = await execa(tsxPath, [cliPath, 'doctor', '--json'], {
      cwd: dir,
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain(WORK_HINT_LINE);
    expect(result.stderr).toBe('');
    expect(() => JSON.parse(result.stdout)).not.toThrow();

    const summarizeJson = await execa(tsxPath, [cliPath, 'summarize', '--format', 'json'], {
      cwd: dir,
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });
    expect(summarizeJson.exitCode).toBe(0);
    expect(summarizeJson.stdout).not.toContain(WORK_HINT_LINE);
    expect(summarizeJson.stderr).toBe('');
    expect(() => JSON.parse(summarizeJson.stdout)).not.toThrow();

    const handoffJson = await execa(tsxPath, [cliPath, 'handoff', '--format=json'], {
      cwd: dir,
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });
    expect(handoffJson.exitCode).toBe(0);
    expect(handoffJson.stdout).not.toContain(WORK_HINT_LINE);
    expect(handoffJson.stderr).toBe('');
    expect(() => JSON.parse(handoffJson.stdout)).not.toThrow();
  });

  test('is hidden on non-zero exit codes and non-human commands', async () => {
    const uninitializedDir = await makeTempDir();
    tempDirs.push(uninitializedDir);

    const failedDoctor = await execa(tsxPath, [cliPath, 'doctor'], {
      cwd: uninitializedDir,
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });
    expect(failedDoctor.exitCode).toBe(1);
    expect(failedDoctor.stdout).not.toContain(WORK_HINT_LINE);

    const versionResult = await execa(tsxPath, [cliPath, 'version'], {
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });
    expect(versionResult.exitCode).toBe(0);
    expect(versionResult.stdout).not.toContain(WORK_HINT_LINE);

    const helpResult = await execa(tsxPath, [cliPath, '--help'], {
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });
    expect(helpResult.exitCode).toBe(0);
    expect(helpResult.stdout).not.toContain(WORK_HINT_LINE);

    const completionResult = await execa(tsxPath, [cliPath, 'completion', 'zsh'], {
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });
    expect(completionResult.exitCode).toBe(0);
    expect(completionResult.stdout).not.toContain(WORK_HINT_LINE);
  });

  test('is hidden for prepare-pr --stdout in a clean local environment', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await execa('git', ['init', '-q'], { cwd: dir });
    await initializeAgentLoop({ cwd: dir });

    const result = await execa(tsxPath, [cliPath, 'prepare-pr', '--stdout'], {
      cwd: dir,
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain(WORK_HINT_LINE);
    expect(result.stderr).not.toContain(WORK_HINT_LINE);
  });

  test('README includes the Using this at work? link', async () => {
    const readme = await readFile(path.resolve('README.md'), 'utf8');
    expect(readme).toContain('## Using this at work?');
    expect(readme).toContain(WORK_HINT_URL);
  });
});
