const AGENTLOOP_REVIEW_GATE_COMMANDS = [
  'badge',
  'check-gates',
  'ci-summary',
  'handoff',
  'maintainer-check',
  'prepare-pr',
  'report',
  'ship',
  'summarize',
];

const AGENTLOOP_REVIEW_GATE_COMMAND_SET = new Set(AGENTLOOP_REVIEW_GATE_COMMANDS);

const POST_VERIFICATION_GATE_PATTERNS = [
  /\bdogfood:strict\b/,
  /\bcheck-gates\b[\s\S]*\s--strict\b/,
  /\brelease-check\b[\s\S]*\s--strict\b/,
];

function shellWords(command: string) {
  return command.match(/"[^"]*"|'[^']*'|\S+/g)?.map((word) => word.replace(/^["']|["']$/g, '')) ?? [];
}

function splitShellCommandSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      current += ch;
      quote = ch;
      continue;
    }
    const next = command[i + 1];
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (current.trim()) segments.push(current.trim());
      current = '';
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '\n' || ch === '\r') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function stripLeadingEnvAssignments(words: string[]) {
  let index = 0;
  while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index] ?? '')) {
    index += 1;
  }
  return words.slice(index);
}

function isAgentLoopEntrypoint(command: string) {
  return command === 'agentloop' || command === 'agentloopkit';
}

function isLocalAgentLoopEntrypoint(command: string) {
  return /(?:^|\/)(?:src|dist)\/cli\/index\.(?:js|ts)$/.test(command);
}

function isNpxOption(command: string) {
  return command === '-y' || command === '--yes' || command === '--no-install';
}

function agentLoopSubcommandIndex(words: string[]) {
  const [command, second] = words;
  if (!command) return -1;

  if (isAgentLoopEntrypoint(command)) return 1;

  if (command === 'npx') {
    let index = 1;
    while (index < words.length && isNpxOption(words[index] ?? '')) index += 1;
    if (words[index] === '--') index += 1;
    return isAgentLoopEntrypoint(words[index] ?? '') ? index + 1 : -1;
  }

  if ((command === 'pnpm' || command === 'npm') && second === 'exec') {
    let index = 2;
    if (words[index] === '--') index += 1;
    return isAgentLoopEntrypoint(words[index] ?? '') ? index + 1 : -1;
  }

  if (command === 'yarn') {
    return isAgentLoopEntrypoint(second ?? '') ? 2 : -1;
  }

  if (command === 'node' || command === 'tsx') {
    return isLocalAgentLoopEntrypoint(second ?? '') ? 2 : -1;
  }

  return -1;
}

function segmentLooksLikePostVerificationGate(segment: string) {
  const words = stripLeadingEnvAssignments(shellWords(segment));
  const firstWord = words[0];
  if (!firstWord || firstWord === 'echo' || firstWord === 'printf') return false;

  if (POST_VERIFICATION_GATE_PATTERNS.some((pattern) => pattern.test(segment))) {
    return true;
  }

  const subcommandIndex = agentLoopSubcommandIndex(words);
  if (subcommandIndex === -1) return false;
  return AGENTLOOP_REVIEW_GATE_COMMAND_SET.has(words[subcommandIndex] ?? '');
}

function uniqueCommands(commands: string[]) {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const command of commands) {
    const clean = command.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  return result;
}

export function looksLikePostVerificationGate(command: string) {
  return splitShellCommandSegments(command).some(segmentLooksLikePostVerificationGate);
}

export function findLikelyPostVerificationGates(commands: string[] | undefined) {
  return uniqueCommands((commands ?? []).filter(looksLikePostVerificationGate));
}
