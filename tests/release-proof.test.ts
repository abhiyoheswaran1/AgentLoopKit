import path from 'node:path';
import { symlink, writeFile } from 'node:fs/promises';
import { execa } from 'execa';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { makeTempDir, removeTempDir, writeJson } from './helpers.js';
import { singleLineInlineCode } from '../src/core/markdown-format.js';
import { checkReleaseProof } from '../src/core/release-proof.js';

const cliPath = path.resolve('src/cli/index.ts');
const tsxPath = path.resolve('node_modules/.bin/tsx');

let tempDirs: string[] = [];

async function git(cwd: string, args: string[]) {
  return execa('git', args, { cwd });
}

async function createReleaseProofRepo(version = '1.2.3', options: { mcpServer?: boolean } = {}) {
  const dir = await makeTempDir();
  const writeMcpServer = options.mcpServer ?? true;
  tempDirs.push(dir);
  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'user.email', 'agentloopkit@example.com']);
  await git(dir, ['config', 'user.name', 'AgentLoopKit Test']);
  await writeJson(path.join(dir, 'package.json'), {
    name: 'agentloopkit',
    version,
    repository: {
      type: 'git',
      url: 'git+https://github.com/abhiyoheswaran1/AgentLoopKit.git',
    },
  });
  if (writeMcpServer) {
    await writeJson(path.join(dir, 'server.json'), {
      name: 'io.github.abhiyoheswaran1/agentloopkit',
      version,
      packages: [
        {
          registryType: 'npm',
          identifier: 'agentloopkit',
          version,
          transport: { type: 'stdio' },
        },
      ],
    });
  }
  await writeFile(path.join(dir, 'README.md'), '# Release proof fixture\n');
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-m', 'Prepare release proof fixture']);
  await git(dir, ['tag', `v${version}`]);
  return dir;
}

function proofFixtures(version = '1.2.3') {
  return {
    npmRegistryJson: JSON.stringify({
      version,
      versions: ['1.0.0', version],
    }),
    githubReleaseJson: JSON.stringify({
      tag_name: `v${version}`,
      html_url: `https://github.com/abhiyoheswaran1/AgentLoopKit/releases/tag/v${version}`,
      draft: false,
      prerelease: false,
      assets: [
        {
          name: `agentloopkit-${version}.tgz`,
          browser_download_url: `https://github.com/abhiyoheswaran1/AgentLoopKit/releases/download/v${version}/agentloopkit-${version}.tgz`,
        },
      ],
    }),
    githubMarketplaceJson: JSON.stringify({
      status: 200,
      url: 'https://github.com/marketplace/actions/agentloopkit',
    }),
    ghcrTagsJson: JSON.stringify({
      name: 'abhiyoheswaran1/agentloopkit',
      tags: ['latest', '1.2', version],
    }),
    mcpRegistryJson: JSON.stringify({
      name: 'io.github.abhiyoheswaran1/agentloopkit',
      version,
      packages: [
        {
          registryType: 'npm',
          identifier: 'agentloopkit',
          version,
          transport: { type: 'stdio' },
        },
      ],
    }),
  };
}

async function writeFixtureFiles(dir: string, fixtures = proofFixtures()) {
  const paths = {
    npmRegistryJsonPath: path.join(dir, 'npm-view.json'),
    githubReleaseJsonPath: path.join(dir, 'github-release.json'),
    githubMarketplaceJsonPath: path.join(dir, 'github-marketplace.json'),
    ghcrTagsJsonPath: path.join(dir, 'ghcr-tags.json'),
    mcpRegistryJsonPath: path.join(dir, 'mcp-registry.json'),
  };
  await writeFile(paths.npmRegistryJsonPath, fixtures.npmRegistryJson);
  await writeFile(paths.githubReleaseJsonPath, fixtures.githubReleaseJson);
  await writeFile(paths.githubMarketplaceJsonPath, fixtures.githubMarketplaceJson);
  await writeFile(paths.ghcrTagsJsonPath, fixtures.ghcrTagsJson);
  await writeFile(paths.mcpRegistryJsonPath, fixtures.mcpRegistryJson);
  return paths;
}

describe('release proof', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(tempDirs.map(removeTempDir));
    tempDirs = [];
  });

  test('reports pass when captured release evidence matches the local version', async () => {
    const dir = await createReleaseProofRepo();
    const fixtures = proofFixtures();

    const result = await checkReleaseProof({
      cwd: dir,
      ...fixtures,
    });

    expect(result.overallStatus).toBe('pass');
    expect(result.package).toEqual({ name: 'agentloopkit', version: '1.2.3' });
    expect(result.git.tagExists).toBe(true);
    expect(result.channels).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'npm', status: 'pass' }),
        expect.objectContaining({ id: 'github-release', status: 'pass' }),
        expect.objectContaining({ id: 'github-marketplace', status: 'pass' }),
        expect.objectContaining({ id: 'ghcr', status: 'pass' }),
        expect.objectContaining({ id: 'mcp-registry', status: 'pass' }),
      ]),
    );
    expect(result.safety.doesNot).toContain('publish packages');
    expect(result.safety.doesNot).toContain('read .env files');
    expect(result.markdown).toContain('# AgentLoopKit Release Proof');
    expect(result.markdown).toContain('GHCR image tag found');
  });

  test('reports when current HEAD differs from the local version tag', async () => {
    const dir = await createReleaseProofRepo();
    await writeFile(path.join(dir, 'unreleased.md'), '# Unreleased change\n');
    await git(dir, ['add', 'unreleased.md']);
    await git(dir, ['commit', '-m', 'Add unreleased change']);
    const headCommit = (await git(dir, ['rev-parse', '--short', 'HEAD'])).stdout.trim();
    const tagCommit = (await git(dir, ['rev-parse', '--short', 'v1.2.3^{commit}'])).stdout.trim();

    const result = await checkReleaseProof({
      cwd: dir,
      ...proofFixtures(),
    });

    expect(result.overallStatus).toBe('pass');
    expect(result.git.commit).toBe(headCommit);
    expect(result.git.tagCommit).toBe(tagCommit);
    expect(result.git.headMatchesTag).toBe(false);
    expect(result.nextAction).toEqual({
      command: 'agentloop release-check',
      reason:
        'Release channels match the local package version, but current HEAD differs from the version tag. Use release-check to decide whether unreleased commits need another release.',
    });
    expect(result.markdown).toContain(`- Tag commit: ${singleLineInlineCode(tagCommit)}`);
    expect(result.markdown).toContain(`- Current commit: ${singleLineInlineCode(headCommit)}`);
    expect(result.markdown).toContain('- HEAD matches tag: `no`');
  });

  test('warns when a post-release channel is missing matching evidence', async () => {
    const dir = await createReleaseProofRepo();
    const fixtures = proofFixtures('1.2.2');

    const result = await checkReleaseProof({
      cwd: dir,
      ...fixtures,
      npmRegistryJson: proofFixtures('1.2.3').npmRegistryJson,
    });

    expect(result.overallStatus).toBe('warn');
    expect(result.channels).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'github-release', status: 'warn' }),
        expect.objectContaining({ id: 'ghcr', status: 'warn' }),
        expect.objectContaining({ id: 'mcp-registry', status: 'warn' }),
      ]),
    );
    expect(result.nextAction.command).toBe('fix release channel proof');
  });

  test('warns when the local release tag is missing even if channel proof matches', async () => {
    const dir = await createReleaseProofRepo();
    await git(dir, ['tag', '-d', 'v1.2.3']);

    const result = await checkReleaseProof({
      cwd: dir,
      ...proofFixtures(),
    });

    expect(result.git.tagExists).toBe(false);
    expect(result.overallStatus).toBe('warn');
    expect(result.nextAction.command).toBe('verify release tag');
  });

  test('warns when the GitHub Marketplace listing is not published', async () => {
    const dir = await createReleaseProofRepo();

    const result = await checkReleaseProof({
      cwd: dir,
      only: 'github-marketplace',
      githubMarketplaceJson: JSON.stringify({
        status: 404,
        url: 'https://github.com/marketplace/actions/agentloopkit',
      }),
    });

    expect(result.overallStatus).toBe('warn');
    expect(result.channels).toEqual([
      expect.objectContaining({
        id: 'github-marketplace',
        status: 'warn',
        message:
          'GitHub Marketplace listing is not published at https://github.com/marketplace/actions/agentloopkit.',
        url: 'https://github.com/marketplace/actions/agentloopkit',
      }),
    ]);
    expect(result.nextAction).toEqual({
      command: 'fix release channel proof',
      reason: 'Missing or mismatched proof: GitHub Marketplace.',
    });
  });

  test('warns instead of crashing when MCP Registry metadata is not configured', async () => {
    const dir = await createReleaseProofRepo('1.2.3', { mcpServer: false });
    const fixtures = proofFixtures();

    const result = await checkReleaseProof({
      cwd: dir,
      npmRegistryJson: fixtures.npmRegistryJson,
      githubReleaseJson: fixtures.githubReleaseJson,
      githubMarketplaceJson: fixtures.githubMarketplaceJson,
      ghcrTagsJson: fixtures.ghcrTagsJson,
    });

    expect(result.overallStatus).toBe('warn');
    expect(result.channels).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'npm', status: 'pass' }),
        expect.objectContaining({ id: 'github-release', status: 'pass' }),
        expect.objectContaining({ id: 'ghcr', status: 'pass' }),
        expect.objectContaining({
          id: 'mcp-registry',
          status: 'warn',
          message: expect.stringContaining('MCP Registry proof is not configured'),
        }),
      ]),
    );
    expect(result.sources.mcpRegistry).toMatchObject({
      command: 'MCP Registry proof',
      exitCode: 1,
    });
  });

  test('checks only the requested release proof channel', async () => {
    const dir = await createReleaseProofRepo();
    const fixtures = proofFixtures();

    const result = await checkReleaseProof({
      cwd: dir,
      only: 'npm',
      npmRegistryJson: fixtures.npmRegistryJson,
    });

    expect(result.overallStatus).toBe('pass');
    expect(result.channels).toEqual([expect.objectContaining({ id: 'npm', status: 'pass' })]);
    expect(result.sources.npm.command).toContain('npm view');
    expect(result.sources.githubRelease).toMatchObject({
      command: 'skipped release-proof channel: github-release',
      exitCode: 0,
    });
    expect(result.sources.githubMarketplace).toMatchObject({
      command: 'skipped release-proof channel: github-marketplace',
      exitCode: 0,
    });
    expect(result.sources.ghcr).toMatchObject({
      command: 'skipped release-proof channel: ghcr',
      exitCode: 0,
    });
    expect(result.sources.mcpRegistry).toMatchObject({
      command: 'skipped release-proof channel: mcp-registry',
      exitCode: 0,
    });
    expect(result.markdown).toContain('Checked channels: `npm`');
    expect(result.markdown).not.toContain('GitHub release proof could not be read');
  });

  test('renders release proof package and channel values on one markdown line', async () => {
    const dir = await createReleaseProofRepo();
    const packageName = 'agentloopkit\n- [x] injected';
    await writeJson(path.join(dir, 'package.json'), {
      name: packageName,
      version: '1.2.3',
      repository: {
        type: 'git',
        url: 'git+https://github.com/abhiyoheswaran1/AgentLoopKit.git',
      },
    });

    const result = await checkReleaseProof({
      cwd: dir,
      only: 'mcp-registry',
      mcpRegistryJson: JSON.stringify({
        name: 'io.github.abhiyoheswaran1/agentloopkit',
        version: '1.2.3',
        packages: [
          {
            registryType: 'npm',
            identifier: packageName,
            version: '1.2.3',
          },
        ],
      }),
    });

    expect(result.package.name).toBe(packageName);
    expect(result.channels[0]?.message).toBe(
      'MCP Registry metadata points at agentloopkit\n- [x] injected@1.2.3.',
    );
    expect(result.markdown).toContain(`- Package: ${singleLineInlineCode(`${packageName}@1.2.3`)}`);
    expect(result.markdown).toContain(
      singleLineInlineCode('MCP Registry metadata points at agentloopkit\n- [x] injected@1.2.3.'),
    );
    expect(result.markdown).not.toContain('\n- [x] injected@1.2.3');
  });

  test('renders release proof channel URLs on one markdown line', async () => {
    const dir = await createReleaseProofRepo();
    const version = '1.2.3';
    const releaseUrl = 'https://github.com/abhiyoheswaran1/AgentLoopKit/releases/tag/v1.2.3\nnext';

    const result = await checkReleaseProof({
      cwd: dir,
      only: 'github-release',
      githubReleaseJson: JSON.stringify({
        tag_name: `v${version}`,
        html_url: releaseUrl,
        draft: false,
        prerelease: false,
        assets: [{ name: `agentloopkit-${version}.tgz` }],
      }),
    });

    expect(result.channels[0]?.url).toBe(releaseUrl);
    expect(result.markdown).toContain(` - ${singleLineInlineCode(releaseUrl)}`);
    expect(result.markdown).not.toContain('v1.2.3\nnext');
  });

  test('CLI prints JSON release proof from captured fixture files', async () => {
    const dir = await createReleaseProofRepo();
    const paths = await writeFixtureFiles(dir);

    const result = await execa(
      tsxPath,
      [
        cliPath,
        'release-proof',
        '--json',
        '--npm-registry-json',
        paths.npmRegistryJsonPath,
        '--github-release-json',
        paths.githubReleaseJsonPath,
        '--github-marketplace-json',
        paths.githubMarketplaceJsonPath,
        '--ghcr-tags-json',
        paths.ghcrTagsJsonPath,
        '--mcp-registry-json',
        paths.mcpRegistryJsonPath,
      ],
      {
        cwd: dir,
        env: { AGENTLOOPKIT_TEST_MARKER: 'do-not-print-marker' },
      },
    );

    expect(result.stderr).toBe('');
    expect(result.stdout).not.toContain('do-not-print');
    const output = JSON.parse(result.stdout);
    expect(output.overallStatus).toBe('pass');
    expect(output.sources.githubRelease.command).toContain('captured GitHub release JSON');
    expect(output.sources.githubMarketplace.command).toContain('captured GitHub Marketplace JSON');
    expect(output.sources.ghcr.command).toContain('captured GHCR tag JSON');
    expect(output.sources.mcpRegistry.command).toContain('captured MCP Registry JSON');
  });

  test('CLI prints selected channel proof with --only', async () => {
    const dir = await createReleaseProofRepo();
    const paths = await writeFixtureFiles(dir);

    const result = await execa(
      tsxPath,
      [
        cliPath,
        'release-proof',
        '--json',
        '--only',
        'npm',
        '--npm-registry-json',
        paths.npmRegistryJsonPath,
      ],
      { cwd: dir },
    );

    expect(result.stderr).toBe('');
    const output = JSON.parse(result.stdout);
    expect(output.overallStatus).toBe('pass');
    expect(output.channels).toEqual([expect.objectContaining({ id: 'npm', status: 'pass' })]);
    expect(output.sources.githubRelease.command).toBe(
      'skipped release-proof channel: github-release',
    );
    expect(output.sources.githubMarketplace.command).toBe(
      'skipped release-proof channel: github-marketplace',
    );
    expect(output.sources.ghcr.command).toBe('skipped release-proof channel: ghcr');
    expect(output.sources.mcpRegistry.command).toBe('skipped release-proof channel: mcp-registry');
  });

  test('CLI rejects invalid --only values before reading proof files', async () => {
    const dir = await createReleaseProofRepo();
    const missingCapturePath = path.join(dir, 'missing-npm-view.json');

    const result = await execa(
      tsxPath,
      [
        cliPath,
        'release-proof',
        '--json',
        '--only',
        'homebrew',
        '--npm-registry-json',
        missingCapturePath,
      ],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.stdout).not.toContain(missingCapturePath);
    expect(JSON.parse(result.stdout)).toEqual({
      error: {
        code: 'RELEASE_PROOF_ONLY_INVALID',
        message:
          'Release proof --only must be one of: npm, github-release, github-marketplace, ghcr, mcp-registry.',
        requestedOnly: 'homebrew',
        allowed: ['npm', 'github-release', 'github-marketplace', 'ghcr', 'mcp-registry'],
      },
    });
  });

  test('CLI emits a JSON error envelope instead of crashing on an invalid npm package name', async () => {
    const dir = await makeTempDir();
    tempDirs.push(dir);
    await git(dir, ['init', '-q']);
    await git(dir, ['config', 'user.email', 'agentloopkit@example.com']);
    await git(dir, ['config', 'user.name', 'AgentLoopKit Test']);
    await writeJson(path.join(dir, 'package.json'), {
      name: 'Invalid Package Name',
      version: '1.2.3',
    });
    await writeFile(path.join(dir, 'README.md'), '# Release proof fixture\n');
    await git(dir, ['add', '.']);
    await git(dir, ['commit', '-m', 'Prepare release proof fixture']);

    const result = await execa(
      tsxPath,
      [cliPath, 'release-proof', '--json', '--only', 'npm'],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).not.toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.error).toBeDefined();
    expect(output.error.code).toBe('NPM_PACKAGE_NAME_INVALID');
    expect(typeof output.error.message).toBe('string');
  });

  test('CLI prints JSON warning instead of crashing when MCP metadata is absent', async () => {
    const dir = await createReleaseProofRepo('1.2.3', { mcpServer: false });
    const paths = await writeFixtureFiles(dir);

    const result = await execa(
      tsxPath,
      [
        cliPath,
        'release-proof',
        '--json',
        '--npm-registry-json',
        paths.npmRegistryJsonPath,
        '--github-release-json',
        paths.githubReleaseJsonPath,
        '--github-marketplace-json',
        paths.githubMarketplaceJsonPath,
        '--ghcr-tags-json',
        paths.ghcrTagsJsonPath,
      ],
      { cwd: dir },
    );

    expect(result.stderr).toBe('');
    const output = JSON.parse(result.stdout);
    expect(output.overallStatus).toBe('warn');
    expect(output.channels).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'mcp-registry',
          status: 'warn',
          message: expect.stringContaining('MCP Registry proof is not configured'),
        }),
      ]),
    );
    expect(output.sources.mcpRegistry).toMatchObject({
      command: 'MCP Registry proof',
      exitCode: 1,
    });
  });

  test('CLI rejects captured proof files that look like env files without printing contents', async () => {
    const dir = await createReleaseProofRepo();
    const paths = await writeFixtureFiles(dir);
    const envPath = path.join(dir, '.env.local');
    await writeFile(envPath, 'SECRET_VALUE=do-not-print\n');

    const result = await execa(
      tsxPath,
      [
        cliPath,
        'release-proof',
        '--json',
        '--npm-registry-json',
        paths.npmRegistryJsonPath,
        '--github-release-json',
        envPath,
        '--ghcr-tags-json',
        paths.ghcrTagsJsonPath,
        '--mcp-registry-json',
        paths.mcpRegistryJsonPath,
      ],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.stdout).not.toContain('do-not-print');
    expect(JSON.parse(result.stdout)).toEqual({
      error: {
        code: 'RELEASE_PROOF_CAPTURE_INVALID',
        message: `Captured GitHub release JSON file must not be an env file: ${envPath}`,
        path: envPath,
        proof: 'github-release',
        reason: 'env-file',
      },
    });
  });

  test('falls back cleanly instead of throwing SyntaxError on malformed package.json or server.json', async () => {
    const dir = await createReleaseProofRepo();
    await writeFile(path.join(dir, 'package.json'), '{not valid json');
    await writeFile(path.join(dir, 'server.json'), '{also invalid json');

    const malformedBoth = await checkReleaseProof({
      cwd: dir,
      only: 'mcp-registry',
    });

    expect(malformedBoth.overallStatus).toBe('warn');
    expect(malformedBoth.package).toEqual({ name: path.basename(dir), version: '0.0.0' });
    expect(malformedBoth.channels).toEqual([
      expect.objectContaining({
        id: 'mcp-registry',
        status: 'warn',
        message: expect.stringContaining('MCP Registry proof is not configured'),
      }),
    ]);

    await writeJson(path.join(dir, 'package.json'), {
      name: 'agentloopkit',
      version: '1.2.3',
    });
    const malformedServerOnly = await checkReleaseProof({
      cwd: dir,
      only: 'mcp-registry',
    });

    expect(malformedServerOnly.overallStatus).toBe('warn');
    expect(malformedServerOnly.package).toEqual({ name: 'agentloopkit', version: '1.2.3' });
    expect(malformedServerOnly.channels).toEqual([
      expect.objectContaining({
        id: 'mcp-registry',
        status: 'warn',
      }),
    ]);
  });

  test('supports string-form repository URL in package.json', async () => {
    const dir = await createReleaseProofRepo('1.2.3');
    await writeJson(path.join(dir, 'package.json'), {
      name: 'agentloopkit',
      version: '1.2.3',
      repository: 'https://github.com/abhiyoheswaran1/AgentLoopKit',
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(proofFixtures('1.2.3').githubReleaseJson, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const result = await checkReleaseProof({
      cwd: dir,
      only: 'github-release',
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.github.com/repos/abhiyoheswaran1/AgentLoopKit/releases/tags/v1.2.3',
      expect.any(Object),
    );
    expect(result.overallStatus).toBe('pass');
    expect(result.channels).toEqual([
      expect.objectContaining({
        id: 'github-release',
        status: 'pass',
      }),
    ]);
  });

  test('CLI rejects symlinked captured proof files targeting env files', async () => {
    const dir = await createReleaseProofRepo();
    const envPath = path.join(dir, '.env');
    const linkPath = path.join(dir, 'github-release.json');
    await writeFile(envPath, 'SECRET_VALUE=do-not-print\n');
    await symlink(envPath, linkPath);

    const result = await execa(
      tsxPath,
      [cliPath, 'release-proof', '--json', '--only', 'github-release', '--github-release-json', linkPath],
      { cwd: dir, reject: false },
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.stdout).not.toContain('do-not-print');
    expect(JSON.parse(result.stdout)).toEqual({
      error: {
        code: 'RELEASE_PROOF_CAPTURE_INVALID',
        message: `Captured GitHub release JSON file must not be an env file: ${linkPath}`,
        path: linkPath,
        proof: 'github-release',
        reason: 'env-file',
      },
    });
  });
});
