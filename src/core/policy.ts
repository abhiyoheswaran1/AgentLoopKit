import path from 'node:path';
import { readdir, readFile, stat } from 'node:fs/promises';
import type { AgentLoopConfig } from './config.js';
import { AgentLoopError } from './errors.js';
import { resolvesInsidePath } from './file-system.js';
import { getTemplateRoot } from './template-renderer.js';

export type ListedPolicy = {
  name: string;
  title: string;
  path: string;
};

export type PolicyDocument = ListedPolicy & {
  content: string;
};

export type PolicyStatusValue = 'current' | 'modified' | 'missing' | 'extra';

export type PolicyStatusEntry = ListedPolicy & {
  status: PolicyStatusValue;
  templatePath: string | null;
};

export type PolicyStatusSummary = Record<PolicyStatusValue, number>;

export type PolicyStatusReport = {
  policies: PolicyStatusEntry[];
  summary: PolicyStatusSummary;
};

export class PolicyDirectoryMissingError extends AgentLoopError {
  public readonly nextCommand = 'agentloop init';

  constructor(public readonly policiesDir: string) {
    super(
      `No AgentLoopKit policy files found. Run \`agentloop init\` to generate ${policiesDir}/.`,
      'POLICY_DIRECTORY_MISSING',
    );
    this.name = 'PolicyDirectoryMissingError';
  }
}

export class PolicyNotFoundError extends AgentLoopError {
  constructor(
    public readonly requestedPolicy: string,
    public readonly availablePolicies: string[],
  ) {
    super(`Policy not found: ${requestedPolicy}`, 'POLICY_NOT_FOUND');
    this.name = 'PolicyNotFoundError';
  }
}

function policyRoot(cwd: string, config: AgentLoopConfig) {
  return path.resolve(cwd, config.paths.agentloopDir, 'policies');
}

function policyDisplayPath(config: AgentLoopConfig) {
  return `${config.paths.agentloopDir}/policies`;
}

function toStoredPath(cwd: string, absolutePath: string) {
  return path.relative(cwd, absolutePath).split(path.sep).join('/');
}

function extractHeading(markdown: string, fallback: string) {
  return markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() || fallback;
}

function normalizePolicyName(policyName: string) {
  return policyName
    .trim()
    .replace(/\.md$/i, '')
    .replace(/-policy$/i, '')
    .toLowerCase();
}

function normalizeContent(content: string) {
  return content.replace(/\r\n/g, '\n');
}

async function ensurePolicyRoot(cwd: string, root: string, policiesDir: string) {
  if (!resolvesInsidePath(cwd, root)) {
    throw new PolicyDirectoryMissingError(policiesDir);
  }
  const rootStat = await stat(root).catch(() => undefined);
  if (!rootStat?.isDirectory()) {
    throw new PolicyDirectoryMissingError(policiesDir);
  }
}

async function readMarkdownFiles(root: string) {
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const absolutePath = path.join(root, entry.name);
    const content = await readFile(absolutePath, 'utf8');
    files.push({
      name: path.basename(entry.name, '.md'),
      fileName: entry.name,
      absolutePath,
      content,
      title: extractHeading(content, path.basename(entry.name, '.md')),
    });
  }

  return files.sort((left, right) => left.name.localeCompare(right.name));
}

export async function listPolicies(options: {
  cwd: string;
  config: AgentLoopConfig;
}): Promise<ListedPolicy[]> {
  const root = policyRoot(options.cwd, options.config);
  await ensurePolicyRoot(options.cwd, root, policyDisplayPath(options.config));
  const policies = await readMarkdownFiles(root);

  return policies.map((policy) => ({
    name: policy.name,
    title: policy.title,
    path: toStoredPath(options.cwd, policy.absolutePath),
  }));
}

export async function readPolicy(options: {
  cwd: string;
  config: AgentLoopConfig;
  policyName: string;
}): Promise<PolicyDocument> {
  const policies = await listPolicies(options);
  const exactStem = options.policyName.trim().replace(/\.md$/i, '');
  const exactStemLower = exactStem.toLowerCase();
  const requested = normalizePolicyName(options.policyName);
  const policy =
    policies.find((candidate) => candidate.name === exactStem) ??
    policies.find((candidate) => candidate.name.toLowerCase() === exactStemLower) ??
    policies.find((candidate) => normalizePolicyName(candidate.name) === requested);

  if (!policy) {
    throw new PolicyNotFoundError(
      options.policyName,
      policies.map((candidate) => candidate.name),
    );
  }

  const root = policyRoot(options.cwd, options.config);
  const absolutePath = path.join(root, path.basename(policy.path));
  const content = await readFile(absolutePath, 'utf8');

  return {
    ...policy,
    content,
  };
}

export async function getPolicyStatus(options: {
  cwd: string;
  config: AgentLoopConfig;
}): Promise<PolicyStatusReport> {
  const root = policyRoot(options.cwd, options.config);
  await ensurePolicyRoot(options.cwd, root, policyDisplayPath(options.config));

  const templateRoot = path.join(getTemplateRoot(), 'policies');
  const [localPolicies, templatePolicies] = await Promise.all([
    readMarkdownFiles(root),
    readMarkdownFiles(templateRoot),
  ]);

  const localByName = new Map(localPolicies.map((policy) => [policy.name, policy]));
  const templateByName = new Map(templatePolicies.map((policy) => [policy.name, policy]));
  const names = [...new Set([...templateByName.keys(), ...localByName.keys()])].sort((left, right) =>
    left.localeCompare(right),
  );
  const summary: PolicyStatusSummary = {
    current: 0,
    modified: 0,
    missing: 0,
    extra: 0,
  };
  const policies = names.map((name): PolicyStatusEntry => {
    const local = localByName.get(name);
    const template = templateByName.get(name);
    const status: PolicyStatusValue = !template
      ? 'extra'
      : !local
        ? 'missing'
        : normalizeContent(local.content) === normalizeContent(template.content)
          ? 'current'
          : 'modified';

    summary[status] += 1;

    return {
      name,
      title: local?.title ?? template?.title ?? name,
      path: toStoredPath(options.cwd, path.join(root, `${name}.md`)),
      status,
      templatePath: template ? `templates/policies/${template.fileName}` : null,
    };
  });

  return {
    policies,
    summary,
  };
}
