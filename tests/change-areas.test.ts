import path from 'node:path';
import { execa } from 'execa';
import { afterEach, describe, expect, test } from 'vitest';
import { classifyChangedFiles, renderCompactChangeAreas } from '../src/core/change-areas.js';
import { createDefaultConfig } from '../src/core/config.js';
import { buildEvidenceMap } from '../src/core/evidence-map.js';
import { makeTempDir, removeTempDir, writeJson } from './helpers.js';

let tempDirs: string[] = [];

describe('change areas', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.map(removeTempDir));
    tempDirs = [];
  });

  test('normalizes leading ./ prefixes before classifying paths', () => {
    const areas = classifyChangedFiles([
      { status: 'M', path: './src/index.ts' },
      { status: 'M', path: './scripts/check.ts' },
      { status: 'M', path: './.github/workflows/ci.yml' },
      { status: 'M', path: './.agentloop/state.json' },
    ]);

    expect(areas.map((area) => [area.key, area.files.map((file) => file.path)])).toEqual([
      ['source', ['./src/index.ts']],
      ['agentloop', ['./.agentloop/state.json']],
      ['ci', ['./scripts/check.ts', './.github/workflows/ci.yml']],
    ]);

    const compact = renderCompactChangeAreas([{ status: 'M', path: './src/index.ts' }]);
    expect(compact).toContain('### Source');
    expect(compact).not.toContain('### Other');
  });

  test('classifies test files under risk-named directories as Tests consistently with buildEvidenceMap', async () => {
    const changedFiles = [{ status: 'M', path: 'tests/auth/callback.test.ts' }];
    const areas = classifyChangedFiles(changedFiles);
    expect(areas.map((area) => area.key)).toEqual(['tests']);

    const compact = renderCompactChangeAreas(changedFiles);
    expect(compact).toContain('### Tests');
    expect(compact).not.toContain('### Risk-Sensitive');

    const dir = await makeTempDir();
    tempDirs.push(dir);
    await execa('git', ['init', '-q'], { cwd: dir });
    const config = createDefaultConfig({
      name: 'demo',
      type: 'typescript-package',
      packageManager: 'npm',
      commands: { test: 'npm test' },
    });
    await writeJson(path.join(dir, 'agentloop.config.json'), config);

    const evidenceMap = await buildEvidenceMap({ cwd: dir, config, changedFiles });
    expect(evidenceMap.files[0]).toMatchObject({
      path: 'tests/auth/callback.test.ts',
      area: 'tests',
      riskSensitive: false,
    });
    expect(evidenceMap.risk.riskSensitiveFileCount).toBe(0);
  });
});
