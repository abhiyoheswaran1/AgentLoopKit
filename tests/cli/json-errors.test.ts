import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { execa } from 'execa';
import { afterEach, describe, expect, test } from 'vitest';
import { CI_ENV_VARS, WORK_HINT_DISABLE_ENV, WORK_HINT_LINE } from '../../src/cli/work-hint.js';
import { makeTempDir, removeTempDir } from '../helpers.js';

const cliPath = path.resolve('src/cli/index.ts');
const tsxPath = path.resolve('node_modules/.bin/tsx');

let tempDirs: string[] = [];

function buildCleanCliEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  const excluded = new Set<string>([...CI_ENV_VARS, WORK_HINT_DISABLE_ENV]);
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !excluded.has(key)) {
      env[key] = value;
    }
  }
  return env;
}

describe('CLI top-level JSON error purity', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.map(removeTempDir));
    tempDirs = [];
  });

  test('emits structured JSON error on stdout for uncaught non-ConfigError failures with --json, --format json, and --format=json', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    // Making agentloop.config.json a directory triggers EISDIR (not a ConfigError),
    // which loadWorkspaceForJsonCommand rethrows to the top-level .catch() handler.
    await mkdir(path.join(dir, 'agentloop.config.json'));

    for (const args of [
      ['artifacts', '--json'],
      ['summarize', '--format', 'json'],
      ['handoff', '--format=json'],
    ]) {
      const result = await execa(tsxPath, [cliPath, ...args], {
        cwd: dir,
        env: buildCleanCliEnv(),
        extendEnv: false,
        reject: false,
      });

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toBe('');
      expect(result.stdout).not.toContain(WORK_HINT_LINE);
      const parsed = JSON.parse(result.stdout) as { error: { code: string; message: string } };
      expect(parsed.error).toBeDefined();
      expect(typeof parsed.error.code).toBe('string');
      expect(parsed.error.code.length).toBeGreaterThan(0);
      expect(parsed.error.message).toMatch(/EISDIR|directory/i);
    }

    const upperCaseFormat = await execa(tsxPath, [cliPath, 'handoff', '--format=JSON'], {
      cwd: dir,
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });
    expect(upperCaseFormat.exitCode).toBe(1);
    expect(upperCaseFormat.stderr).toBe('');
    expect(upperCaseFormat.stdout).not.toContain(WORK_HINT_LINE);
    const upperParsed = JSON.parse(upperCaseFormat.stdout) as {
      error: { code: string; message: string };
    };
    expect(upperParsed.error.code).toBe('UNSUPPORTED_OUTPUT_FORMAT');
  });

  test('keeps Commander parse errors on stderr', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);

    const result = await execa(tsxPath, [cliPath, 'version', '--json', '--redact-paths'], {
      cwd: dir,
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain("unknown option '--redact-paths'");
  });

  test('preserves plain-text stderr errors when JSON output was not requested', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await mkdir(path.join(dir, 'agentloop.config.json'));

    const result = await execa(tsxPath, [cliPath, 'task', 'show', '--', '--json'], {
      cwd: dir,
      env: buildCleanCliEnv(),
      extendEnv: false,
      reject: false,
    });

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('agentloop:');
    expect(result.stderr).toMatch(/EISDIR|directory/i);
  });
});
