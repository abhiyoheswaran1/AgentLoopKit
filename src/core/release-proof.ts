import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { execa } from 'execa';
import { pathExists } from './file-system.js';
import { singleLineInlineCode as inlineCode } from './markdown-format.js';
import { checkNpmStatus } from './npm-status.js';

export type ReleaseProofStatus = 'pass' | 'warn' | 'fail';

export const releaseProofChannelIds = [
  'npm',
  'github-release',
  'github-marketplace',
  'ghcr',
  'mcp-registry',
] as const;

export type ReleaseProofChannelId = (typeof releaseProofChannelIds)[number];

export type ReleaseProofChannel = {
  id: ReleaseProofChannelId;
  name: string;
  status: ReleaseProofStatus;
  message: string;
  url?: string;
};

export type ReleaseProofSource = {
  command: string;
  exitCode: number;
  error?: string;
};

export type ReleaseProofResult = {
  overallStatus: ReleaseProofStatus;
  package: {
    name: string;
    version: string;
  };
  git: {
    tag: string;
    tagExists: boolean;
    commit: string;
    tagCommit: string;
    headMatchesTag: boolean;
  };
  checkedChannels: ReleaseProofChannelId[];
  channels: ReleaseProofChannel[];
  sources: {
    npm: ReleaseProofSource;
    githubRelease: ReleaseProofSource;
    githubMarketplace: ReleaseProofSource;
    ghcr: ReleaseProofSource;
    mcpRegistry: ReleaseProofSource;
  };
  nextAction: {
    command: string;
    reason: string;
  };
  safety: {
    does: string[];
    doesNot: string[];
  };
  markdown: string;
};

type PackageMetadata = {
  name: string;
  version: string;
  repositoryUrl?: string;
  mcpName?: string;
};

type HttpJsonResult = {
  source: ReleaseProofSource;
  value?: unknown;
};

const DEFAULT_TIMEOUT_MS = 15_000;

function valueAsRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function valueAsString(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function valueAsBoolean(value: unknown) {
  return typeof value === 'boolean' ? value : undefined;
}

function valueAsStringArray(value: unknown) {
  return Array.isArray(value)
    ? value.map(valueAsString).filter((item): item is string => Boolean(item))
    : [];
}

async function readPackageMetadata(cwd: string): Promise<PackageMetadata> {
  const fallback: PackageMetadata = { name: path.basename(cwd), version: '0.0.0' };
  const packagePath = path.join(cwd, 'package.json');
  if (!(await pathExists(packagePath))) {
    return fallback;
  }

  let parsedValue: unknown;
  try {
    parsedValue = JSON.parse(await readFile(packagePath, 'utf8')) as unknown;
  } catch {
    return fallback;
  }
  const parsed = valueAsRecord(parsedValue);
  if (!parsed) {
    return fallback;
  }
  return {
    name: valueAsString(parsed.name) ?? fallback.name,
    version: valueAsString(parsed.version) ?? fallback.version,
    repositoryUrl:
      valueAsString(parsed.repository) ?? valueAsString(valueAsRecord(parsed.repository)?.url),
    mcpName: valueAsString(parsed.mcpName),
  };
}

async function readServerMcpName(cwd: string) {
  const serverPath = path.join(cwd, 'server.json');
  if (!(await pathExists(serverPath))) return undefined;
  try {
    const parsed = valueAsRecord(JSON.parse(await readFile(serverPath, 'utf8')) as unknown);
    return valueAsString(parsed?.name);
  } catch {
    return undefined;
  }
}

async function readActionName(cwd: string) {
  const actionPath = path.join(cwd, 'action.yml');
  if (!(await pathExists(actionPath))) return undefined;
  const content = await readFile(actionPath, 'utf8');
  const match = content.match(/^name:\s*['"]?([^'"\n#]+?)['"]?\s*(?:#.*)?$/m);
  return valueAsString(match?.[1]);
}

function marketplaceSlugFromActionName(actionName: string) {
  return actionName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function githubRepoFromUrl(repositoryUrl: string | undefined) {
  if (!repositoryUrl) return undefined;
  const match = repositoryUrl.match(/github\.com[:/]+([^/]+)\/([^/.#]+)(?:\.git)?/i);
  if (!match) return undefined;
  return {
    owner: match[1],
    repo: match[2],
  };
}

async function gitTagExists(cwd: string, version: string) {
  const result = await execa('git', ['rev-parse', '--verify', '--quiet', `v${version}^{commit}`], {
    cwd,
    reject: false,
  });
  return result.exitCode === 0;
}

async function gitTagCommit(cwd: string, version: string) {
  const result = await execa('git', ['rev-parse', '--short', `v${version}^{commit}`], {
    cwd,
    reject: false,
  });
  return result.exitCode === 0 ? result.stdout.trim() : '';
}

async function gitCommit(cwd: string) {
  const result = await execa('git', ['rev-parse', '--short', 'HEAD'], {
    cwd,
    reject: false,
  });
  return result.exitCode === 0 ? result.stdout.trim() : '';
}

function sourceFromFixture(command: string): ReleaseProofSource {
  return { command, exitCode: 0 };
}

function sourceFromError(command: string, error: string): ReleaseProofSource {
  return { command, exitCode: 1, error };
}

function sourceFromSkipped(channelId: ReleaseProofChannelId): ReleaseProofSource {
  return { command: `skipped release-proof channel: ${channelId}`, exitCode: 0 };
}

function parseCapturedJson(json: string, command: string): HttpJsonResult {
  try {
    return {
      source: sourceFromFixture(command),
      value: JSON.parse(json) as unknown,
    };
  } catch (error) {
    return {
      source: sourceFromError(
        command,
        error instanceof Error ? error.message : 'captured JSON could not be parsed',
      ),
    };
  }
}

async function fetchJson(url: string, timeoutMs: number): Promise<HttpJsonResult> {
  try {
    const response = await fetch(url, {
      headers: {
        accept: 'application/json',
        'user-agent': 'agentloopkit-release-proof',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await response.text();
    if (!response.ok) {
      return {
        source: sourceFromError(`GET ${url}`, `HTTP ${response.status}: ${body.slice(0, 200)}`),
      };
    }
    return {
      source: { command: `GET ${url}`, exitCode: 0 },
      value: JSON.parse(body) as unknown,
    };
  } catch (error) {
    return {
      source: sourceFromError(`GET ${url}`, error instanceof Error ? error.message : String(error)),
    };
  }
}

async function fetchHttpStatus(url: string, timeoutMs: number): Promise<HttpJsonResult> {
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      headers: {
        'user-agent': 'agentloopkit-release-proof',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return {
      source: { command: `HEAD ${url}`, exitCode: 0 },
      value: { status: response.status, url },
    };
  } catch (error) {
    return {
      source: sourceFromError(
        `HEAD ${url}`,
        error instanceof Error ? error.message : String(error),
      ),
    };
  }
}

function bearerChallengeParams(header: string | null) {
  if (!header || !/^Bearer\s+/i.test(header)) return undefined;
  const params = new Map<string, string>();
  for (const match of header.matchAll(/(\w+)="([^"]+)"/g)) {
    params.set(match[1], match[2]);
  }
  const realm = params.get('realm');
  if (!realm) return undefined;
  return {
    realm,
    service: params.get('service'),
    scope: params.get('scope'),
  };
}

async function fetchGhcrTagsJson(url: string, timeoutMs: number): Promise<HttpJsonResult> {
  try {
    const response = await fetch(url, {
      headers: {
        accept: 'application/json',
        'user-agent': 'agentloopkit-release-proof',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await response.text();
    if (response.ok) {
      return {
        source: { command: `GET ${url}`, exitCode: 0 },
        value: JSON.parse(body) as unknown,
      };
    }

    const challenge = bearerChallengeParams(response.headers.get('www-authenticate'));
    if (response.status !== 401 || !challenge) {
      return {
        source: sourceFromError(`GET ${url}`, `HTTP ${response.status}: ${body.slice(0, 200)}`),
      };
    }

    const tokenUrl = new URL(challenge.realm);
    if (challenge.service) tokenUrl.searchParams.set('service', challenge.service);
    if (challenge.scope) tokenUrl.searchParams.set('scope', challenge.scope);
    const tokenResponse = await fetch(tokenUrl, {
      headers: {
        accept: 'application/json',
        'user-agent': 'agentloopkit-release-proof',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const tokenBody = await tokenResponse.text();
    if (!tokenResponse.ok) {
      return {
        source: sourceFromError(
          `GET ${url}`,
          `anonymous GHCR token request failed with HTTP ${tokenResponse.status}: ${tokenBody.slice(
            0,
            200,
          )}`,
        ),
      };
    }
    const tokenJson = JSON.parse(tokenBody) as { token?: unknown };
    const token = valueAsString(tokenJson.token);
    if (!token) {
      return {
        source: sourceFromError(
          `GET ${url}`,
          'anonymous GHCR token response did not include a token',
        ),
      };
    }

    const retry = await fetch(url, {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        'user-agent': 'agentloopkit-release-proof',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const retryBody = await retry.text();
    if (!retry.ok) {
      return {
        source: sourceFromError(`GET ${url}`, `HTTP ${retry.status}: ${retryBody.slice(0, 200)}`),
      };
    }
    return {
      source: { command: `GET ${url} with anonymous GHCR bearer challenge`, exitCode: 0 },
      value: JSON.parse(retryBody) as unknown,
    };
  } catch (error) {
    return {
      source: sourceFromError(`GET ${url}`, error instanceof Error ? error.message : String(error)),
    };
  }
}

function githubReleaseProof(value: unknown, version: string) {
  const release = valueAsRecord(value);
  const tagName = valueAsString(release?.tag_name);
  const htmlUrl = valueAsString(release?.html_url);
  const draft = valueAsBoolean(release?.draft) ?? false;
  const prerelease = valueAsBoolean(release?.prerelease) ?? false;
  const assets = Array.isArray(release?.assets)
    ? release.assets.map(valueAsRecord).filter((item): item is Record<string, unknown> => !!item)
    : [];
  const assetNames = assets.map((asset) => valueAsString(asset.name)).filter(Boolean);
  const expectedAsset = `agentloopkit-${version}.tgz`;
  const matchingTag = tagName === `v${version}`;
  const matchingAsset = assetNames.includes(expectedAsset);

  return {
    status: matchingTag && matchingAsset && !draft ? ('pass' as const) : ('warn' as const),
    message:
      matchingTag && matchingAsset && !draft
        ? `GitHub release v${version} is public with ${expectedAsset}.`
        : `GitHub release proof is missing v${version}, ${expectedAsset}, or public release state.`,
    url: htmlUrl,
    prerelease,
  };
}

function githubMarketplaceProof(value: unknown, fallbackUrl?: string) {
  const record = valueAsRecord(value);
  const rawStatus = record?.status;
  const status =
    typeof rawStatus === 'number'
      ? rawStatus
      : typeof rawStatus === 'string'
        ? Number(rawStatus)
        : undefined;
  const url = valueAsString(record?.url) ?? fallbackUrl ?? 'unknown';
  const published = typeof status === 'number' && status >= 200 && status < 300;

  return {
    status: published ? ('pass' as const) : ('warn' as const),
    message: published
      ? `GitHub Marketplace listing is published at ${url}.`
      : `GitHub Marketplace listing is not published at ${url}.`,
    url,
  };
}

function ghcrProof(value: unknown, version: string) {
  const record = valueAsRecord(value);
  const tags = valueAsStringArray(record?.tags);
  const hasVersion = tags.includes(version);
  return {
    status: hasVersion ? ('pass' as const) : ('warn' as const),
    message: hasVersion
      ? `GHCR image tag found for ${version}.`
      : `GHCR tag list does not include ${version}.`,
  };
}

function mcpServerRecord(value: unknown) {
  const record = valueAsRecord(value);
  if (!record) return undefined;
  const directServer = valueAsRecord(record.server);
  if (directServer) return directServer;
  if (valueAsString(record.name)) return record;
  const servers = Array.isArray(record.servers)
    ? record.servers.map(valueAsRecord).filter((item): item is Record<string, unknown> => !!item)
    : [];
  return servers
    .map((item) => valueAsRecord(item.server) ?? item)
    .find((item) => valueAsString(item.name));
}

function mcpRegistryProof(
  value: unknown,
  options: { version: string; packageName: string; mcpName: string },
) {
  const server = mcpServerRecord(value);
  const packages = Array.isArray(server?.packages)
    ? server.packages.map(valueAsRecord).filter((item): item is Record<string, unknown> => !!item)
    : [];
  const serverName = valueAsString(server?.name);
  const serverVersion = valueAsString(server?.version);
  const matchingPackage = packages.some(
    (item) =>
      valueAsString(item.registryType) === 'npm' &&
      valueAsString(item.identifier) === options.packageName &&
      valueAsString(item.version) === options.version,
  );
  const matches =
    serverName === options.mcpName && serverVersion === options.version && matchingPackage;

  return {
    status: matches ? ('pass' as const) : ('warn' as const),
    message: matches
      ? `MCP Registry metadata points at ${options.packageName}@${options.version}.`
      : `MCP Registry proof does not match ${options.mcpName} ${options.packageName}@${options.version}.`,
  };
}

function channel(
  id: ReleaseProofChannelId,
  name: string,
  status: ReleaseProofStatus,
  message: string,
  url?: string,
): ReleaseProofChannel {
  return { id, name, status, message, ...(url ? { url } : {}) };
}

function overallStatus(
  channels: ReleaseProofChannel[],
  strict: boolean,
  gitTagExists: boolean,
): ReleaseProofStatus {
  if (channels.some((item) => item.status === 'fail')) return 'fail';
  if (!gitTagExists && strict) return 'fail';
  if (strict && channels.some((item) => item.status === 'warn')) return 'fail';
  if (!gitTagExists) return 'warn';
  if (channels.some((item) => item.status === 'warn')) return 'warn';
  return 'pass';
}

function chooseNextAction(result: {
  gitTagExists: boolean;
  headMatchesTag: boolean;
  channels: ReleaseProofChannel[];
  status: ReleaseProofStatus;
}) {
  if (!result.gitTagExists) {
    return {
      command: 'verify release tag',
      reason: 'The local git tag for this package version was not found.',
    };
  }
  const missing = result.channels.filter((item) => item.status !== 'pass');
  if (missing.length > 0) {
    return {
      command: 'fix release channel proof',
      reason: `Missing or mismatched proof: ${missing.map((item) => item.name).join(', ')}.`,
    };
  }
  if (!result.headMatchesTag) {
    return {
      command: 'agentloop release-check',
      reason:
        'Release channels match the local package version, but current HEAD differs from the version tag. Use release-check to decide whether unreleased commits need another release.',
    };
  }
  return {
    command: 'record release proof',
    reason: 'All checked release channels match the local package version.',
  };
}

function renderMarkdown(result: Omit<ReleaseProofResult, 'markdown'>) {
  const channels = result.channels
    .map(
      (item) =>
        `- [${inlineCode(item.status)}] ${inlineCode(item.name)}: ${inlineCode(item.message)}${
          item.url ? ` - ${inlineCode(item.url)}` : ''
        }`,
    )
    .join('\n');
  return `# AgentLoopKit Release Proof

- Overall status: ${inlineCode(result.overallStatus)}
- Package: ${inlineCode(`${result.package.name}@${result.package.version}`)}
- Git tag: ${inlineCode(result.git.tag)} (${result.git.tagExists ? 'found' : 'missing'})
- Tag commit: ${inlineCode(result.git.tagCommit || 'unknown')}
- Current commit: ${inlineCode(result.git.commit || 'unknown')}
- HEAD matches tag: ${inlineCode(result.git.headMatchesTag ? 'yes' : 'no')}
- Checked channels: ${result.checkedChannels.map((item) => inlineCode(item)).join(', ')}

## Channels

${channels}

## Next Action

Run ${inlineCode(result.nextAction.command)}.

${result.nextAction.reason}

## Safety

This command checks release evidence only. Live mode queries public package, release, container, and MCP registry metadata with a timeout. Captured JSON mode reads only the files passed with explicit flags.

It does not publish packages, create tags, create GitHub releases, read npm tokens, read GitHub tokens, read .env files, upload files, post comments, or change package metadata.
`;
}

export async function checkReleaseProof(options: {
  cwd: string;
  strict?: boolean;
  npmRegistryJson?: string;
  githubReleaseJson?: string;
  githubMarketplaceJson?: string;
  ghcrTagsJson?: string;
  mcpRegistryJson?: string;
  only?: ReleaseProofChannelId;
  timeoutMs?: number;
}): Promise<ReleaseProofResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const packageMetadata = await readPackageMetadata(options.cwd);
  const version = packageMetadata.version;
  const gitTag = `v${version}`;
  const gitTagFound = await gitTagExists(options.cwd, version);
  const commit = await gitCommit(options.cwd);
  const tagCommit = gitTagFound ? await gitTagCommit(options.cwd, version) : '';
  const headMatchesTag = Boolean(commit && tagCommit && commit === tagCommit);
  const checkedChannels = options.only ? [options.only] : [...releaseProofChannelIds];
  const shouldCheck = (channelId: ReleaseProofChannelId) => checkedChannels.includes(channelId);
  const repo = githubRepoFromUrl(packageMetadata.repositoryUrl);
  const actionName = shouldCheck('github-marketplace')
    ? await readActionName(options.cwd)
    : undefined;
  const marketplaceUrl = actionName
    ? `https://github.com/marketplace/actions/${marketplaceSlugFromActionName(actionName)}`
    : undefined;
  const mcpName = shouldCheck('mcp-registry')
    ? (packageMetadata.mcpName ?? (await readServerMcpName(options.cwd)))
    : undefined;

  const npmStatus = shouldCheck('npm')
    ? await checkNpmStatus({
        cwd: options.cwd,
        packageName: packageMetadata.name,
        localVersion: version,
        registryJson: options.npmRegistryJson,
        timeoutMs,
      })
    : {
        source: sourceFromSkipped('npm'),
        status: 'unknown' as const,
      };
  const npmChannel = shouldCheck('npm')
    ? channel(
        'npm',
        'npm',
        npmStatus.status === 'current' ? 'pass' : 'warn',
        npmStatus.status === 'current'
          ? `npm latest matches ${packageMetadata.name}@${version}.`
          : `npm latest does not match ${packageMetadata.name}@${version}.`,
      )
    : undefined;

  const githubUrl = repo
    ? `https://api.github.com/repos/${repo.owner}/${repo.repo}/releases/tags/${encodeURIComponent(gitTag)}`
    : undefined;
  const githubResult = shouldCheck('github-release')
    ? options.githubReleaseJson
      ? parseCapturedJson(options.githubReleaseJson, 'captured GitHub release JSON')
      : githubUrl
        ? await fetchJson(githubUrl, timeoutMs)
        : {
            source: sourceFromError(
              'GitHub release proof',
              'package.json repository is not a GitHub repository URL',
            ),
          }
    : { source: sourceFromSkipped('github-release') };
  const githubProof = shouldCheck('github-release')
    ? githubResult.value
      ? githubReleaseProof(githubResult.value, version)
      : {
          status: 'warn' as const,
          message: `GitHub release proof could not be read: ${githubResult.source.error ?? 'unknown error'}.`,
          url: undefined,
        }
    : undefined;

  const githubMarketplaceResult = shouldCheck('github-marketplace')
    ? options.githubMarketplaceJson
      ? parseCapturedJson(options.githubMarketplaceJson, 'captured GitHub Marketplace JSON')
      : marketplaceUrl
        ? await fetchHttpStatus(marketplaceUrl, timeoutMs)
        : {
            source: sourceFromError(
              'GitHub Marketplace proof',
              'root action.yml name is not configured',
            ),
          }
    : { source: sourceFromSkipped('github-marketplace') };
  const githubMarketplace = shouldCheck('github-marketplace')
    ? githubMarketplaceResult.value
      ? githubMarketplaceProof(githubMarketplaceResult.value, marketplaceUrl)
      : {
          status: 'warn' as const,
          message: `GitHub Marketplace proof could not be read: ${githubMarketplaceResult.source.error ?? 'unknown error'}.`,
          url: marketplaceUrl,
        }
    : undefined;

  const owner = repo?.owner.toLowerCase();
  const imageName = packageMetadata.name.toLowerCase();
  const ghcrUrl = owner ? `https://ghcr.io/v2/${owner}/${imageName}/tags/list` : undefined;
  const ghcrResult = shouldCheck('ghcr')
    ? options.ghcrTagsJson
      ? parseCapturedJson(options.ghcrTagsJson, 'captured GHCR tag JSON')
      : ghcrUrl
        ? await fetchGhcrTagsJson(ghcrUrl, timeoutMs)
        : {
            source: sourceFromError(
              'GHCR tag proof',
              'package.json repository owner was not found',
            ),
          }
    : { source: sourceFromSkipped('ghcr') };
  const ghcr = shouldCheck('ghcr')
    ? ghcrResult.value
      ? ghcrProof(ghcrResult.value, version)
      : {
          status: 'warn' as const,
          message: `GHCR proof could not be read: ${ghcrResult.source.error ?? 'unknown error'}.`,
        }
    : undefined;

  const mcpResult = shouldCheck('mcp-registry')
    ? !mcpName
      ? {
          source: sourceFromError(
            'MCP Registry proof',
            'package.json mcpName or server.json name is not configured',
          ),
        }
      : options.mcpRegistryJson
        ? parseCapturedJson(options.mcpRegistryJson, 'captured MCP Registry JSON')
        : await fetchJson(
            `https://registry.modelcontextprotocol.io/v0.1/servers/${encodeURIComponent(
              mcpName,
            )}/versions/latest`,
            timeoutMs,
          )
    : { source: sourceFromSkipped('mcp-registry') };
  const mcp = shouldCheck('mcp-registry')
    ? !mcpName
      ? {
          status: 'warn' as const,
          message:
            'MCP Registry proof is not configured because package.json mcpName or server.json name is missing.',
        }
      : mcpResult.value
        ? mcpRegistryProof(mcpResult.value, {
            version,
            packageName: packageMetadata.name,
            mcpName,
          })
        : {
            status: 'warn' as const,
            message: `MCP Registry proof could not be read: ${mcpResult.source.error ?? 'unknown error'}.`,
          }
    : undefined;

  const channels = [
    npmChannel,
    githubProof
      ? channel(
          'github-release',
          'GitHub release',
          githubProof.status,
          githubProof.message,
          githubProof.url,
        )
      : undefined,
    githubMarketplace
      ? channel(
          'github-marketplace',
          'GitHub Marketplace',
          githubMarketplace.status,
          githubMarketplace.message,
          githubMarketplace.url,
        )
      : undefined,
    ghcr ? channel('ghcr', 'GHCR', ghcr.status, ghcr.message) : undefined,
    mcp ? channel('mcp-registry', 'MCP Registry', mcp.status, mcp.message) : undefined,
  ].filter((item): item is ReleaseProofChannel => Boolean(item));
  const status = overallStatus(channels, options.strict ?? false, gitTagFound);
  const withoutMarkdown = {
    overallStatus: status,
    package: {
      name: packageMetadata.name,
      version,
    },
    git: {
      tag: gitTag,
      tagExists: gitTagFound,
      commit,
      tagCommit,
      headMatchesTag,
    },
    checkedChannels,
    channels,
    sources: {
      npm: npmStatus.source,
      githubRelease: githubResult.source,
      githubMarketplace: githubMarketplaceResult.source,
      ghcr: ghcrResult.source,
      mcpRegistry: mcpResult.source,
    },
    nextAction: chooseNextAction({ gitTagExists: gitTagFound, headMatchesTag, channels, status }),
    safety: {
      does: [
        'reads local package metadata',
        'checks local git tag state',
        'queries public release and Marketplace metadata when captured JSON is not provided',
        'requests an anonymous GHCR bearer token when public tag listing requires it',
        'reads only explicit captured JSON files when fixture flags are provided',
      ],
      doesNot: [
        'publish packages',
        'create tags',
        'create GitHub releases',
        'read npm tokens',
        'read GitHub tokens',
        'read .env files',
        'upload files',
        'post comments',
        'change package metadata',
      ],
    },
  };

  return {
    ...withoutMarkdown,
    markdown: renderMarkdown(withoutMarkdown),
  };
}
