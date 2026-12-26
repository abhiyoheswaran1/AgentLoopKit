import path from 'node:path';
import {
  AGENTLOOP_DIR,
  AGENTLOOP_FILE,
  AGENTLOOP_MANIFEST_FILE,
  AGENTS_FILE,
  CURRENT_TEMPLATE_VERSION,
} from './constants.js';
import { readSafeTextFile, resolvesInsidePath } from './file-system.js';

const MAX_HARNESS_FILE_BYTES = 256 * 1024;

export type HarnessTopicId =
  | 'agent-start'
  | 'loop-control'
  | 'ship'
  | 'prepare-pr'
  | 'run-ledger'
  | 'maintainer-check'
  | 'review-context'
  | 'upgrade-safety';

export type HarnessFileStatus = 'current' | 'review' | 'missing';
export type HarnessUpgradeStatus = 'pass' | 'warn';

export type HarnessUpgradeFile = {
  path: string;
  exists: boolean;
  status: HarnessFileStatus;
  presentTopics: HarnessTopicId[];
  missingTopics: HarnessTopicId[];
};

export type HarnessUpgradeSuggestion = {
  topic: HarnessTopicId;
  title: string;
  targetFiles: string[];
  copyMarkdown: string;
};

export type HarnessManifestStatus = {
  path: string;
  exists: boolean;
  status: 'current' | 'missing' | 'older' | 'newer' | 'invalid';
  templateVersion?: number;
  currentTemplateVersion: number;
};

export type HarnessUpgradeReport = {
  status: HarnessUpgradeStatus;
  dryRun: boolean;
  writesFiles: false;
  targetDirectory: string;
  manifest: HarnessManifestStatus;
  files: HarnessUpgradeFile[];
  suggestions: HarnessUpgradeSuggestion[];
  nextSteps: string[];
};

type TopicDefinition = {
  id: HarnessTopicId;
  needles: string[];
  match?: 'any' | 'all';
};

const TOPICS: TopicDefinition[] = [
  {
    id: 'agent-start',
    needles: [
      'agentloop doctor',
      'agentloop start',
      'agentloop context handles',
      'agentloop context show',
      'avoid broad',
    ],
    match: 'all',
  },
  {
    id: 'loop-control',
    needles: ['agentloop ready', 'agentloop loop', 'agentloop loop run', 'agentloop loop scorecard'],
    match: 'all',
  },
  { id: 'ship', needles: ['agentloop ship'] },
  { id: 'prepare-pr', needles: ['agentloop prepare-pr'] },
  { id: 'run-ledger', needles: ['.agentloop/runs', 'agentloop runs', 'agentloop intent'] },
  { id: 'maintainer-check', needles: ['agentloop maintainer-check'] },
  { id: 'review-context', needles: ['agentloop review-context'] },
  { id: 'upgrade-safety', needles: ['agentloop upgrade-harness', 'upgrade-harness'] },
];

const HARNESS_FILES = [
  AGENTS_FILE,
  AGENTLOOP_FILE,
  path.posix.join(AGENTLOOP_DIR, 'harness', 'commands.md'),
  path.posix.join(AGENTLOOP_DIR, 'README.md'),
] as const;

const TOPIC_SUGGESTIONS: Record<HarnessTopicId, { title: string; copyMarkdown: string }> = {
  'agent-start': {
    title: 'Agent Start preflight and source handles',
    copyMarkdown:
      '- Before broad repo or file reads, run `agentloop doctor --redact-paths`, then `agentloop start --for generic --goal implement --redact-paths`; list handles with `agentloop context handles`, then expand only needed source truth with `agentloop context show <handle>` to avoid broad repo reads.',
  },
  'loop-control': {
    title: 'Readiness gates and local loop contracts',
    copyMarkdown:
      '- Use `agentloop ready` for a read-only readiness gate, and use `agentloop loop create`, `agentloop loop tick`, `agentloop loop run`, `agentloop loop scorecard`, `agentloop loop status`, and `agentloop loop report` to record local loop contracts, guarded runner passes, pre-flight decisions, token receipts, and stop reasons. Use `loop run` only when the loop contract has an explicit runner command.',
  },
  ship: {
    title: 'Review-readiness ship gate',
    copyMarkdown:
      '- Before review, run `agentloop ship` to check task clarity, verification freshness, gates, handoff readiness, and risk flags.',
  },
  'prepare-pr': {
    title: 'PR preparation from evidence',
    copyMarkdown:
      '- After `agentloop ship`, run `agentloop prepare-pr` to generate a PR title and reviewer-ready body from local evidence.',
  },
  'run-ledger': {
    title: 'Local run ledger and file intent',
    copyMarkdown:
      '- Use `agentloop runs`, `agentloop show-run <id>`, and `agentloop intent <file>` to inspect local run history and file intent.',
  },
  'maintainer-check': {
    title: 'Maintainer reviewability check',
    copyMarkdown:
      '- Run `agentloop maintainer-check` when evaluating whether an agent-assisted PR has enough task and verification evidence to review.',
  },
  'review-context': {
    title: 'Read-only agent context snapshot',
    copyMarkdown:
      '- Use `agentloop review-context` when an agent needs one read-only snapshot of task, policy, report, run, gate, and next-action state.',
  },
  'upgrade-safety': {
    title: 'Safe harness upgrades',
    copyMarkdown:
      '- Run `agentloop upgrade-harness --details` after updating AgentLoopKit to see which local guidance files need manual edits. It writes nothing.',
  },
};

function repoPath(cwd: string, relativePath: string) {
  return path.join(cwd, ...relativePath.split('/'));
}

function detectPresentTopics(content: string) {
  const normalized = content.toLowerCase();
  return TOPICS.filter((topic) => {
    const matcher = (needle: string) => normalized.includes(needle.toLowerCase());
    return topic.match === 'all'
      ? topic.needles.every(matcher)
      : topic.needles.some(matcher);
  }).map((topic) => topic.id);
}

async function inspectHarnessFile(cwd: string, relativePath: string): Promise<HarnessUpgradeFile> {
  const absolutePath = repoPath(cwd, relativePath);
  if (!resolvesInsidePath(cwd, absolutePath)) {
    return {
      path: relativePath,
      exists: false,
      status: 'missing',
      presentTopics: [],
      missingTopics: TOPICS.map((topic) => topic.id),
    };
  }
  const fileResult = await readSafeTextFile(absolutePath, { maxBytes: MAX_HARNESS_FILE_BYTES });
  if (fileResult.status !== 'ok') {
    return {
      path: relativePath,
      exists: false,
      status: 'missing',
      presentTopics: [],
      missingTopics: TOPICS.map((topic) => topic.id),
    };
  }

  const presentTopics = detectPresentTopics(fileResult.content);
  const presentSet = new Set(presentTopics);
  const missingTopics = TOPICS.map((topic) => topic.id).filter((topic) => !presentSet.has(topic));

  return {
    path: relativePath,
    exists: true,
    status: missingTopics.length ? 'review' : 'current',
    presentTopics,
    missingTopics,
  };
}

async function inspectManifest(cwd: string): Promise<HarnessManifestStatus> {
  const manifestPath = AGENTLOOP_MANIFEST_FILE;
  const absolutePath = repoPath(cwd, manifestPath);
  if (!resolvesInsidePath(cwd, absolutePath)) {
    return {
      path: manifestPath,
      exists: false,
      status: 'invalid',
      currentTemplateVersion: CURRENT_TEMPLATE_VERSION,
    };
  }
  const manifestResult = await readSafeTextFile(absolutePath, {
    maxBytes: MAX_HARNESS_FILE_BYTES,
  });
  if (manifestResult.status === 'missing') {
    return {
      path: manifestPath,
      exists: false,
      status: 'missing',
      currentTemplateVersion: CURRENT_TEMPLATE_VERSION,
    };
  }
  if (manifestResult.status !== 'ok') {
    return {
      path: manifestPath,
      exists: true,
      status: 'invalid',
      currentTemplateVersion: CURRENT_TEMPLATE_VERSION,
    };
  }

  try {
    const manifest = JSON.parse(manifestResult.content) as unknown;
    const rawTemplateVersion =
      manifest && typeof manifest === 'object' && !Array.isArray(manifest)
        ? (manifest as { templateVersion?: unknown }).templateVersion
        : undefined;
    const templateVersion =
      typeof rawTemplateVersion === 'number' &&
      Number.isInteger(rawTemplateVersion) &&
      rawTemplateVersion >= 1
        ? rawTemplateVersion
        : undefined;
    if (templateVersion === undefined) {
      return {
        path: manifestPath,
        exists: true,
        status: 'invalid',
        currentTemplateVersion: CURRENT_TEMPLATE_VERSION,
      };
    }

    return {
      path: manifestPath,
      exists: true,
      status:
        templateVersion === CURRENT_TEMPLATE_VERSION
          ? 'current'
          : templateVersion < CURRENT_TEMPLATE_VERSION
            ? 'older'
            : 'newer',
      templateVersion,
      currentTemplateVersion: CURRENT_TEMPLATE_VERSION,
    };
  } catch {
    return {
      path: manifestPath,
      exists: true,
      status: 'invalid',
      currentTemplateVersion: CURRENT_TEMPLATE_VERSION,
    };
  }
}

function buildNextSteps(report: Pick<HarnessUpgradeReport, 'manifest' | 'files'>) {
  const nextSteps = [
    'Run `agentloop upgrade-harness` after updating the CLI to inspect existing harness guidance.',
  ];

  if (report.manifest.status !== 'current') {
    nextSteps.push('Run `agentloop init --dry-run` to see missing generated files before writing.');
  }

  if (report.files.some((file) => file.status !== 'current')) {
    nextSteps.push(
      'Manually copy the relevant guidance into AGENTS.md, AGENTLOOP.md, or .agentloop/harness/*; AgentLoopKit will not overwrite local edits.',
    );
    nextSteps.push(
      'Use the current loop for new work now: `agentloop create-task`, `agentloop start`, `agentloop verify`, `agentloop ship`, `agentloop prepare-pr`, `agentloop maintainer-check`.',
    );
  } else {
    nextSteps.push('Harness guidance already mentions the current agent-readiness loop.');
  }

  return nextSteps;
}

function buildSuggestions(files: HarnessUpgradeFile[]): HarnessUpgradeSuggestion[] {
  return TOPICS.flatMap((topic) => {
    const targetFiles = files
      .filter((file) => file.missingTopics.includes(topic.id))
      .map((file) => file.path);
    if (!targetFiles.length) return [];

    return [
      {
        topic: topic.id,
        title: TOPIC_SUGGESTIONS[topic.id].title,
        targetFiles,
        copyMarkdown: TOPIC_SUGGESTIONS[topic.id].copyMarkdown,
      },
    ];
  });
}

export async function inspectHarnessUpgrade(options: {
  cwd: string;
  dryRun?: boolean;
}): Promise<HarnessUpgradeReport> {
  const cwd = path.resolve(options.cwd);
  const manifest = await inspectManifest(cwd);
  const files = await Promise.all(HARNESS_FILES.map((file) => inspectHarnessFile(cwd, file)));
  const suggestions = buildSuggestions(files);
  const status: HarnessUpgradeStatus =
    manifest.status === 'current' && files.every((file) => file.status === 'current')
      ? 'pass'
      : 'warn';

  const base = {
    status,
    dryRun: Boolean(options.dryRun),
    writesFiles: false as const,
    targetDirectory: cwd,
    manifest,
    files,
    suggestions,
  };

  return {
    ...base,
    nextSteps: buildNextSteps(base),
  };
}
