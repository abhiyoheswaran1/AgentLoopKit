export const WORK_HINT_URL = 'https://www.baseframelabs.com/team';
export const WORK_HINT_LINE = `Using this at work? ${WORK_HINT_URL} (set BASEFRAME_NO_WORK_HINT=1 to hide)`;

export const WORK_HINT_FLAG = '--no-work-hint';
export const WORK_HINT_DISABLE_ENV = 'BASEFRAME_NO_WORK_HINT';

export const CI_ENV_VARS = [
  'CI',
  'GITHUB_ACTIONS',
  'GITLAB_CI',
  'CIRCLECI',
  'BUILDKITE',
  'JENKINS_URL',
  'TF_BUILD',
] as const;

const NON_HUMAN_FLAGS = new Set([
  '--json',
  '--github-comment',
  '--stdout',
  '--version',
  '-V',
  '--help',
  '-h',
]);

const NON_HUMAN_COMMANDS = new Set(['mcp-server', 'completion', 'badge', 'version', 'help']);

const RAW_PASSTHROUGH_SUBCOMMANDS = new Set(['policy:show', 'task:show']);

function isTruthyCiValue(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== '' && normalized !== '0' && normalized !== 'false';
}

export function isCiEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return CI_ENV_VARS.some((name) => isTruthyCiValue(env[name]));
}

export function isWorkHintDisabledByEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env[WORK_HINT_DISABLE_ENV];
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

export function stripWorkHintFlag(args: readonly string[]): {
  args: string[];
  disabledByFlag: boolean;
} {
  let disabledByFlag = false;
  let seenDoubleDash = false;
  const filtered: string[] = [];

  for (const arg of args) {
    if (!seenDoubleDash) {
      if (arg === '--') {
        seenDoubleDash = true;
        filtered.push(arg);
        continue;
      }
      if (arg === WORK_HINT_FLAG) {
        disabledByFlag = true;
        continue;
      }
    }
    filtered.push(arg);
  }

  return { args: filtered, disabledByFlag };
}

function getArgsBeforeDoubleDash(args: readonly string[]): string[] {
  const doubleDashIndex = args.indexOf('--');
  return doubleDashIndex === -1 ? [...args] : args.slice(0, doubleDashIndex);
}

export function isJsonOutputInvocation(args: readonly string[]): boolean {
  const optionArgs = getArgsBeforeDoubleDash(args);

  for (let i = 0; i < optionArgs.length; i += 1) {
    const arg = optionArgs[i];
    if (arg === '--json') {
      return true;
    }
    if (/^--format=json$/i.test(arg)) {
      return true;
    }
    if (arg === '--format') {
      const next = optionArgs[i + 1];
      if (next !== undefined && next.trim().toLowerCase() === 'json') {
        return true;
      }
      if (next !== undefined) {
        i += 1;
      }
    }
  }

  return false;
}

export function isMachineReadableOrNonHumanInvocation(args: readonly string[]): boolean {
  const optionArgs = getArgsBeforeDoubleDash(args);
  const positionals: string[] = [];

  for (let i = 0; i < optionArgs.length; i += 1) {
    const arg = optionArgs[i];
    if (NON_HUMAN_FLAGS.has(arg)) {
      return true;
    }
    if (/^--format=json$/i.test(arg)) {
      return true;
    }
    if (arg === '--format') {
      const next = optionArgs[i + 1];
      if (next !== undefined && next.trim().toLowerCase() === 'json') {
        return true;
      }
      if (next !== undefined) {
        i += 1;
      }
      continue;
    }
    if (!arg.startsWith('-')) {
      positionals.push(arg);
    }
  }

  if (positionals.length === 0) {
    return true;
  }

  const [command, subcommand] = positionals;
  if (NON_HUMAN_COMMANDS.has(command)) {
    return true;
  }

  if (subcommand && RAW_PASSTHROUGH_SUBCOMMANDS.has(`${command}:${subcommand}`)) {
    return true;
  }

  return false;
}

export type ShouldShowWorkHintOptions = {
  args: readonly string[];
  env?: NodeJS.ProcessEnv;
  exitCode?: number | string | null;
  disabledByFlag?: boolean;
};

export function shouldShowWorkHint(options: ShouldShowWorkHintOptions): boolean {
  const { args, env = process.env, exitCode, disabledByFlag = false } = options;

  if (exitCode !== undefined && exitCode !== null && exitCode !== 0 && exitCode !== '0') {
    return false;
  }

  if (disabledByFlag) {
    return false;
  }

  const optionArgs = getArgsBeforeDoubleDash(args);
  if (optionArgs.includes(WORK_HINT_FLAG)) {
    return false;
  }

  if (isCiEnvironment(env)) {
    return false;
  }

  if (isWorkHintDisabledByEnv(env)) {
    return false;
  }

  if (isMachineReadableOrNonHumanInvocation(args)) {
    return false;
  }

  return true;
}
