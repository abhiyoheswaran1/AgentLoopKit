import path from 'node:path';
import { mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { execa } from 'execa';
import { afterEach, describe, expect, test } from 'vitest';
import { createDefaultConfig } from '../src/core/config.js';
import { inlineCode, singleLineInlineCode } from '../src/core/markdown-format.js';
import {
  applyPolicyPack,
  listPolicyPacks,
  PolicyPackManifestError,
  readPolicyPack,
} from '../src/core/policy-packs.js';
import { makeTempDir, removeTempDir, writeJson } from './helpers.js';

const cliPath = path.resolve('src/cli/index.ts');
const tsxPath = path.resolve('node_modules/.bin/tsx');

let tempDirs: string[] = [];

async function createPolicyPackFixture() {
  const dir = await makeTempDir();
  tempDirs.push(dir);
  const config = {
    ...createDefaultConfig({
      name: 'policy-pack-demo',
      type: 'generic',
      packageManager: 'npm',
    }),
    policies: {
      packs: [{ name: 'org-review', path: '.agentloop/policy-packs/org-review' }],
    },
  };
  await writeJson(path.join(dir, 'agentloop.config.json'), config);
  await mkdir(path.join(dir, '.agentloop/policy-packs/org-review/policies'), { recursive: true });
  await writeJson(path.join(dir, '.agentloop/policy-packs/org-review/manifest.json'), {
    name: 'org-review',
    title: 'Org Review Pack',
    description: 'Local organization review rules.',
    policies: ['review-evidence-policy.md', 'release-policy.md'],
  });
  await writeFile(
    path.join(dir, '.agentloop/policy-packs/org-review/policies/review-evidence-policy.md'),
    '# Review Evidence Policy\n\nRequire task, verification, and handoff evidence.\n',
  );
  await writeFile(
    path.join(dir, '.agentloop/policy-packs/org-review/policies/release-policy.md'),
    '# Release Policy\n\nRelease only after the release gate passes.\n',
  );
  return { dir, config };
}

async function createPolicyPackFixtureWithLineBreaks() {
  const dir = await makeTempDir();
  tempDirs.push(dir);
  const packName = 'org\nreview';
  const packTitle = 'Org\nReview Pack';
  const packDescription = 'Local\norganization review rules.';
  const createdPolicyFile = 'release\npolicy.md';
  const skippedPolicyFile = 'review\nevidence-policy.md';
  const config = {
    ...createDefaultConfig({
      name: 'policy-pack-demo',
      type: 'generic',
      packageManager: 'npm',
    }),
    policies: {
      packs: [{ name: packName, path: '.agentloop/policy-packs/org-review' }],
    },
  };
  await writeJson(path.join(dir, 'agentloop.config.json'), config);
  await mkdir(path.join(dir, '.agentloop/policy-packs/org-review/policies'), { recursive: true });
  await writeJson(path.join(dir, '.agentloop/policy-packs/org-review/manifest.json'), {
    name: packName,
    title: packTitle,
    description: packDescription,
    policies: [createdPolicyFile, skippedPolicyFile],
  });
  await writeFile(
    path.join(dir, '.agentloop/policy-packs/org-review/policies', createdPolicyFile),
    '# Release Policy\n\nRelease only after the release gate passes.\n',
  );
  await writeFile(
    path.join(dir, '.agentloop/policy-packs/org-review/policies', skippedPolicyFile),
    '# Review Evidence Policy\n\nRequire task, verification, and handoff evidence.\n',
  );
  await mkdir(path.join(dir, '.agentloop/policies'), { recursive: true });
  await writeFile(
    path.join(dir, '.agentloop/policies', skippedPolicyFile),
    '# Review Evidence Policy\n\nLocal customized rule.\n',
  );
  return {
    dir,
    config,
    packName,
    packTitle,
    packDescription,
    createdPolicyFile,
    skippedPolicyFile,
  };
}

describe('policy packs', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.map(removeTempDir));
    tempDirs = [];
  });

  test('lists bundled and configured local organization policy packs', async () => {
    const { dir, config } = await createPolicyPackFixture();

    const packs = await listPolicyPacks({ cwd: dir, config });

    expect(packs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'agentloop-baseline',
          source: 'bundled',
          policyCount: 8,
        }),
        expect.objectContaining({
          name: 'org-review',
          title: 'Org Review Pack',
          source: 'local',
          path: '.agentloop/policy-packs/org-review',
          policyCount: 2,
        }),
      ]),
    );
  });

  test('reads configured local policy packs without allowing path traversal', async () => {
    const { dir, config } = await createPolicyPackFixture();

    await expect(
      readPolicyPack({ cwd: dir, config, packName: 'org-review' }),
    ).resolves.toMatchObject({
      name: 'org-review',
      title: 'Org Review Pack',
      policies: [
        {
          fileName: 'release-policy.md',
          title: 'Release Policy',
          path: '.agentloop/policy-packs/org-review/policies/release-policy.md',
        },
        {
          fileName: 'review-evidence-policy.md',
          title: 'Review Evidence Policy',
          path: '.agentloop/policy-packs/org-review/policies/review-evidence-policy.md',
        },
      ],
    });
    await expect(readPolicyPack({ cwd: dir, config, packName: '../secrets' })).rejects.toThrow(
      'Policy pack not found',
    );
  });

  test('applies a policy pack by creating missing policies and skipping existing files', async () => {
    const { dir, config } = await createPolicyPackFixture();
    await mkdir(path.join(dir, '.agentloop/policies'), { recursive: true });
    await writeFile(
      path.join(dir, '.agentloop/policies/review-evidence-policy.md'),
      '# Review Evidence Policy\n\nLocal customized rule.\n',
    );

    const dryRun = await applyPolicyPack({
      cwd: dir,
      config,
      packName: 'org-review',
      dryRun: true,
    });
    const applied = await applyPolicyPack({ cwd: dir, config, packName: 'org-review' });

    expect(dryRun).toMatchObject({
      dryRun: true,
      writesFiles: false,
      created: ['.agentloop/policies/release-policy.md'],
      skipped: ['.agentloop/policies/review-evidence-policy.md'],
    });
    expect(applied).toMatchObject({
      dryRun: false,
      writesFiles: true,
      created: ['.agentloop/policies/release-policy.md'],
      skipped: ['.agentloop/policies/review-evidence-policy.md'],
    });
    await expect(
      readFile(path.join(dir, '.agentloop/policies/release-policy.md'), 'utf8'),
    ).resolves.toContain('Release only after the release gate passes.');
    await expect(
      readFile(path.join(dir, '.agentloop/policies/review-evidence-policy.md'), 'utf8'),
    ).resolves.toContain('Local customized rule.');
  });

  test('rejects malformed policy pack manifest JSON with PolicyPackManifestError', async () => {
    const { dir, config } = await createPolicyPackFixture();
    await writeFile(
      path.join(dir, '.agentloop/policy-packs/org-review/manifest.json'),
      '{not valid json',
    );

    await expect(listPolicyPacks({ cwd: dir, config })).rejects.toMatchObject({
      name: 'PolicyPackManifestError',
      code: 'POLICY_PACK_MANIFEST_INVALID',
    });
    await expect(readPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      PolicyPackManifestError,
    );
    await expect(applyPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      PolicyPackManifestError,
    );
  });

  test('rejects policy pack manifest entries that escape the policies directory', async () => {
    const { dir, config } = await createPolicyPackFixture();
    await writeJson(path.join(dir, '.agentloop/policy-packs/org-review/manifest.json'), {
      name: 'org-review',
      title: 'Org Review Pack',
      description: 'Local organization review rules.',
      policies: ['../escaped-policy.md'],
    });

    await expect(readPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      PolicyPackManifestError,
    );
    await expect(applyPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      /must be a simple Markdown filename/i,
    );
  });

  test.each([
    ['name', '   '],
    ['title', ''],
    ['description', '\t'],
  ])('rejects local policy pack manifests with empty %s metadata', async (field, value) => {
    const { dir, config } = await createPolicyPackFixture();
    await writeJson(path.join(dir, '.agentloop/policy-packs/org-review/manifest.json'), {
      name: 'org-review',
      title: 'Org Review Pack',
      description: 'Local organization review rules.',
      policies: ['review-evidence-policy.md'],
      [field]: value,
    });

    await expect(listPolicyPacks({ cwd: dir, config })).rejects.toThrow(PolicyPackManifestError);
    await expect(readPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      new RegExp(`${field} must be a non-empty string`, 'i'),
    );
  });

  test('rejects local policy pack manifests whose name does not match the configured pack name', async () => {
    const { dir, config } = await createPolicyPackFixture();
    await writeJson(path.join(dir, '.agentloop/policy-packs/org-review/manifest.json'), {
      name: 'platform-review',
      title: 'Org Review Pack',
      description: 'Local organization review rules.',
      policies: ['review-evidence-policy.md'],
    });

    await expect(listPolicyPacks({ cwd: dir, config })).rejects.toThrow(PolicyPackManifestError);
    await expect(readPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      /manifest name must match configured pack name/i,
    );
    await expect(applyPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      /manifest name must match configured pack name/i,
    );
  });

  test('rejects policy files that resolve outside the pack policy directory', async () => {
    const { dir, config } = await createPolicyPackFixture();
    const outsideDir = await makeTempDir('agentloopkit-outside-policy-pack-');
    tempDirs.push(outsideDir);
    const outsidePolicy = path.join(outsideDir, 'review-evidence-policy.md');
    const linkedPolicy = path.join(
      dir,
      '.agentloop/policy-packs/org-review/policies/review-evidence-policy.md',
    );
    await writeFile(outsidePolicy, '# Outside Policy\n\nThis content must not be read.\n');
    await rm(linkedPolicy);
    await symlink(outsidePolicy, linkedPolicy);

    await expect(readPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      PolicyPackManifestError,
    );
    await expect(applyPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      /must stay inside the pack policies directory/i,
    );
  });

  test('exposes policy pack list, show, and apply through the CLI', async () => {
    const { dir } = await createPolicyPackFixture();
    await mkdir(path.join(dir, '.agentloop/policies'), { recursive: true });

    const list = await execa(tsxPath, [cliPath, 'policy', 'packs', '--json'], { cwd: dir });
    const show = await execa(tsxPath, [cliPath, 'policy', 'pack', 'show', 'org-review', '--json'], {
      cwd: dir,
    });
    const apply = await execa(
      tsxPath,
      [cliPath, 'policy', 'pack', 'apply', 'org-review', '--dry-run', '--json'],
      { cwd: dir },
    );

    expect(JSON.parse(list.stdout).packs).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'org-review', source: 'local' })]),
    );
    expect(JSON.parse(show.stdout).pack).toMatchObject({
      name: 'org-review',
      title: 'Org Review Pack',
    });
    expect(JSON.parse(apply.stdout)).toMatchObject({
      dryRun: true,
      writesFiles: false,
      created: [
        '.agentloop/policies/release-policy.md',
        '.agentloop/policies/review-evidence-policy.md',
      ],
    });
  });

  test('accepts redact-paths on policy pack commands without changing JSON output', async () => {
    const { dir } = await createPolicyPackFixture();
    await mkdir(path.join(dir, '.agentloop/policies'), { recursive: true });

    const packsHuman = await execa(tsxPath, [cliPath, 'policy', 'packs', '--redact-paths'], {
      cwd: dir,
    });
    const showHuman = await execa(
      tsxPath,
      [cliPath, 'policy', 'pack', 'show', 'org-review', '--redact-paths'],
      { cwd: dir },
    );
    const applyHuman = await execa(
      tsxPath,
      [cliPath, 'policy', 'pack', 'apply', 'org-review', '--dry-run', '--redact-paths'],
      { cwd: dir },
    );
    const packsJson = await execa(tsxPath, [cliPath, 'policy', 'packs', '--json'], { cwd: dir });
    const redactedPacksJson = await execa(
      tsxPath,
      [cliPath, 'policy', 'packs', '--json', '--redact-paths'],
      { cwd: dir },
    );
    const applyJson = await execa(
      tsxPath,
      [cliPath, 'policy', 'pack', 'apply', 'org-review', '--dry-run', '--json'],
      { cwd: dir },
    );
    const redactedApplyJson = await execa(
      tsxPath,
      [cliPath, 'policy', 'pack', 'apply', 'org-review', '--dry-run', '--json', '--redact-paths'],
      { cwd: dir },
    );

    expect(packsHuman.stdout).toContain('AgentLoopKit policy packs:');
    expect(showHuman.stdout).toContain('# Org Review Pack');
    expect(applyHuman.stdout).toContain('# AgentLoopKit Policy Pack Apply');
    expect(JSON.parse(redactedPacksJson.stdout)).toEqual(JSON.parse(packsJson.stdout));
    expect(JSON.parse(redactedApplyJson.stdout)).toEqual(JSON.parse(applyJson.stdout));
  });

  test('prints policy pack human output values containing line breaks on one Markdown line', async () => {
    const { dir, packName, packTitle, packDescription, createdPolicyFile, skippedPolicyFile } =
      await createPolicyPackFixtureWithLineBreaks();
    const createdPolicyPath = `.agentloop/policies/${createdPolicyFile}`;
    const skippedPolicyPath = `.agentloop/policies/${skippedPolicyFile}`;

    const list = await execa(tsxPath, [cliPath, 'policy', 'packs'], { cwd: dir });
    const show = await execa(tsxPath, [cliPath, 'policy', 'pack', 'show', packName], {
      cwd: dir,
    });
    const apply = await execa(
      tsxPath,
      [cliPath, 'policy', 'pack', 'apply', packName, '--dry-run'],
      { cwd: dir },
    );
    const applyJson = await execa(
      tsxPath,
      [cliPath, 'policy', 'pack', 'apply', packName, '--dry-run', '--json'],
      { cwd: dir },
    );

    expect(list.stdout).toContain(
      `- ${singleLineInlineCode(packName)} (${singleLineInlineCode('local')})`,
    );
    expect(list.stdout).toContain(`  ${singleLineInlineCode(packTitle)} - 2 policy file(s)`);
    expect(list.stdout).not.toContain(`- ${inlineCode(packName)} (${inlineCode('local')})`);

    expect(show.stdout).toContain('# Org\\nReview Pack');
    expect(show.stdout).toContain('Local\\norganization review rules.');
    expect(show.stdout).toContain(`- Name: ${singleLineInlineCode(packName)}`);
    expect(show.stdout).toContain(`- ${singleLineInlineCode(createdPolicyFile)}`);
    expect(show.stdout).toContain(`- ${singleLineInlineCode(skippedPolicyFile)}`);
    expect(show.stdout).not.toContain(`- Name: ${inlineCode(packName)}`);
    expect(show.stdout).not.toContain(`- ${inlineCode(createdPolicyFile)}`);

    expect(apply.stdout).toContain(`- Pack: ${singleLineInlineCode(packName)}`);
    expect(apply.stdout).toContain(`- ${singleLineInlineCode(createdPolicyPath)}`);
    expect(apply.stdout).toContain(`- ${singleLineInlineCode(skippedPolicyPath)}`);
    expect(apply.stdout).not.toContain(`- Pack: ${inlineCode(packName)}`);
    expect(apply.stdout).not.toContain(`- ${inlineCode(createdPolicyPath)}`);

    expect(JSON.parse(applyJson.stdout)).toMatchObject({
      pack: { name: packName, title: packTitle, description: packDescription },
      created: [createdPolicyPath],
      skipped: [skippedPolicyPath],
    });
  });

  test('rejects configured local pack paths that symlink outside the repo', async () => {
    const dir = await makeTempDir();
    const outsidePack = await makeTempDir('agentloopkit-outside-pack-root-');
    tempDirs.push(dir, outsidePack);
    const config = {
      ...createDefaultConfig({
        name: 'policy-pack-demo',
        type: 'generic',
        packageManager: 'npm',
      }),
      policies: {
        packs: [{ name: 'org-review', path: '.agentloop/policy-packs/org-review' }],
      },
    };
    await writeJson(path.join(dir, 'agentloop.config.json'), config);
    await mkdir(path.join(outsidePack, 'policies'), { recursive: true });
    await writeJson(path.join(outsidePack, 'manifest.json'), {
      name: 'org-review',
      title: 'Outside Pack',
      description: 'Should not load.',
      policies: ['release-policy.md'],
    });
    await writeFile(path.join(outsidePack, 'policies/release-policy.md'), '# Outside\n');
    await mkdir(path.join(dir, '.agentloop/policy-packs'), { recursive: true });
    await symlink(outsidePack, path.join(dir, '.agentloop/policy-packs/org-review'), 'dir');

    await expect(listPolicyPacks({ cwd: dir, config })).rejects.toThrow(PolicyPackManifestError);
    await expect(readPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      /policy pack path must stay inside the repository/i,
    );
    await expect(applyPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      /policy pack path must stay inside the repository/i,
    );
  });

  test('rejects configured local packs whose manifest.json is missing', async () => {
    const { dir, config } = await createPolicyPackFixture();
    await rm(path.join(dir, '.agentloop/policy-packs/org-review/manifest.json'));

    await expect(listPolicyPacks({ cwd: dir, config })).rejects.toThrow(PolicyPackManifestError);
    await expect(readPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      /failed to read or parse manifest JSON/i,
    );
    await expect(applyPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      PolicyPackManifestError,
    );
  });

  test('rejects manifests with unknown fields, duplicate policy entries, or ".md" filenames', async () => {
    const { dir, config } = await createPolicyPackFixture();
    const manifestPath = path.join(dir, '.agentloop/policy-packs/org-review/manifest.json');

    await writeJson(manifestPath, {
      name: 'org-review',
      title: 'Org Review Pack',
      description: 'Local organization review rules.',
      policies: ['review-evidence-policy.md'],
      policy: ['release-policy.md'],
    });
    await expect(listPolicyPacks({ cwd: dir, config })).rejects.toThrow(
      /unknown manifest field\(s\): policy/i,
    );

    await writeJson(manifestPath, {
      name: 'org-review',
      title: 'Org Review Pack',
      description: 'Local organization review rules.',
      policies: ['review-evidence-policy.md', 'Review-Evidence-Policy.md'],
    });
    await expect(readPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      /duplicate policy entry/i,
    );

    await writeJson(manifestPath, {
      name: 'org-review',
      title: 'Org Review Pack',
      description: 'Local organization review rules.',
      policies: ['.md'],
    });
    await expect(readPolicyPack({ cwd: dir, config, packName: 'org-review' })).rejects.toThrow(
      /must be a simple Markdown filename/i,
    );
  });

  test('rejects duplicate local pack names and local packs shadowing bundled packs', async () => {
    const { dir, config } = await createPolicyPackFixture();
    const secondPackDir = path.join(dir, '.agentloop/policy-packs/org-review-dup');
    await mkdir(path.join(secondPackDir, 'policies'), { recursive: true });
    await writeJson(path.join(secondPackDir, 'manifest.json'), {
      name: 'ORG-REVIEW',
      title: 'Duplicate Org Review Pack',
      description: 'Duplicate name.',
      policies: ['release-policy.md'],
    });
    await writeFile(path.join(secondPackDir, 'policies/release-policy.md'), '# Release\n');

    const dupConfig = {
      ...config,
      policies: {
        packs: [
          { name: 'org-review', path: '.agentloop/policy-packs/org-review' },
          { name: 'ORG-REVIEW', path: '.agentloop/policy-packs/org-review-dup' },
        ],
      },
    };
    await expect(listPolicyPacks({ cwd: dir, config: dupConfig })).rejects.toThrow(
      /duplicate policy pack name/i,
    );
    await expect(
      readPolicyPack({ cwd: dir, config: dupConfig, packName: 'org-review' }),
    ).rejects.toThrow(PolicyPackManifestError);

    const shadowDir = path.join(dir, '.agentloop/policy-packs/agentloop-baseline');
    await mkdir(path.join(shadowDir, 'policies'), { recursive: true });
    await writeJson(path.join(shadowDir, 'manifest.json'), {
      name: 'agentloop-baseline',
      title: 'Shadowed Baseline',
      description: 'Attempts to shadow bundled pack.',
      policies: ['release-policy.md'],
    });
    await writeFile(path.join(shadowDir, 'policies/release-policy.md'), '# Release\n');
    const shadowConfig = {
      ...config,
      policies: {
        packs: [{ name: 'agentloop-baseline', path: '.agentloop/policy-packs/agentloop-baseline' }],
      },
    };
    await expect(listPolicyPacks({ cwd: dir, config: shadowConfig })).rejects.toThrow(
      /duplicate policy pack name/i,
    );
    await expect(
      readPolicyPack({ cwd: dir, config: shadowConfig, packName: 'agentloop-baseline' }),
    ).rejects.toThrow(PolicyPackManifestError);
  });

  test('refuses broken symlink targets during applyPolicyPack for both dry-run and write', async () => {
    const { dir, config } = await createPolicyPackFixture();
    await mkdir(path.join(dir, '.agentloop/policies'), { recursive: true });
    const targetPath = path.join(dir, '.agentloop/policies/release-policy.md');
    await symlink(path.join(dir, 'does-not-exist.md'), targetPath);

    await expect(
      applyPolicyPack({ cwd: dir, config, packName: 'org-review', dryRun: true }),
    ).rejects.toMatchObject({ code: 'SYMLINK_WRITE_REFUSED' });
    await expect(
      applyPolicyPack({ cwd: dir, config, packName: 'org-review', dryRun: false }),
    ).rejects.toMatchObject({ code: 'SYMLINK_WRITE_REFUSED' });
  });

  test('prints invalid manifest and AgentLoopError failures as JSON on policy pack commands', async () => {
    const { dir } = await createPolicyPackFixture();
    const manifestPath = path.join(dir, '.agentloop/policy-packs/org-review/manifest.json');
    const resolvedManifestPath = await realpath(manifestPath);
    await writeFile(manifestPath, '{invalid json');

    const commands = [
      ['policy', 'packs', '--json'],
      ['policy', 'pack', 'show', 'org-review', '--json'],
      ['policy', 'pack', 'apply', 'org-review', '--json'],
    ];

    for (const args of commands) {
      const result = await execa(tsxPath, [cliPath, ...args], {
        cwd: dir,
        reject: false,
      });

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toEqual({
        error: {
          code: 'POLICY_PACK_MANIFEST_INVALID',
          manifestPath: resolvedManifestPath,
          message: expect.stringContaining('Invalid policy pack manifest'),
        },
      });
    }

    await writeJson(manifestPath, {
      name: 'org-review',
      title: 'Org Review Pack',
      description: 'Local organization review rules.',
      policies: ['release-policy.md', 'review-evidence-policy.md'],
    });
    await mkdir(path.join(dir, '.agentloop/policies'), { recursive: true });
    await symlink(
      path.join(dir, 'missing-target.md'),
      path.join(dir, '.agentloop/policies/release-policy.md'),
    );

    const symlinkResult = await execa(
      tsxPath,
      [cliPath, 'policy', 'pack', 'apply', 'org-review', '--dry-run', '--json'],
      { cwd: dir, reject: false },
    );

    expect(symlinkResult.exitCode).toBe(1);
    expect(symlinkResult.stderr).toBe('');
    expect(JSON.parse(symlinkResult.stdout)).toMatchObject({
      error: {
        code: 'SYMLINK_WRITE_REFUSED',
        message: expect.stringContaining('Refusing to write through symbolic link'),
      },
    });
  });
});
