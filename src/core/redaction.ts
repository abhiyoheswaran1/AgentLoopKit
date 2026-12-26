import path from 'node:path';

function pathVariants(root: string) {
  const trimmed = root.trim();
  if (!trimmed || trimmed === path.parse(trimmed).root) return [];
  const cleanRoot = trimmed.replace(/[\\/]+$/, '');
  if (!cleanRoot || cleanRoot === path.parse(cleanRoot).root || /^[A-Za-z]:$/.test(cleanRoot)) {
    return [];
  }

  const variants = new Set([
    cleanRoot,
    cleanRoot.replace(/\\/g, '/'),
    cleanRoot.replace(/\//g, '\\'),
  ]);

  if (cleanRoot.startsWith('/var/')) variants.add(`/private${cleanRoot}`);
  if (cleanRoot.startsWith('/private/var/')) variants.add(cleanRoot.replace(/^\/private/, ''));
  if (cleanRoot.startsWith('/tmp/')) variants.add(`/private${cleanRoot}`);
  if (cleanRoot.startsWith('/private/tmp/')) variants.add(cleanRoot.replace(/^\/private/, ''));

  for (const variant of [...variants]) {
    if (/^[A-Za-z]:/.test(variant)) {
      variants.add(variant[0].toUpperCase() + variant.slice(1));
      variants.add(variant[0].toLowerCase() + variant.slice(1));
    }
  }

  return [...variants].filter(Boolean);
}

function inferredAgentLoopRoots(value: string) {
  const roots = new Set<string>();
  const windowsPattern =
    /(?:^|[\s"'`([{=])([A-Za-z]:[\\/](?:(?!\s(?:\/|[A-Za-z]:[\\/]))[^\r\n`])*?(?=[\\/]\.agentloop(?:[\\/]|$)))/g;
  const posixPattern =
    /(?:^|[\s"'`([{=])(\/(?!\/)(?:(?!\s(?:\/|[A-Za-z]:[\\/]))[^\r\n`])*?(?=\/\.agentloop(?:\/|$)))/g;
  const labeledWindowsPattern = /:\s+([A-Za-z]:[^\r\n`]+)/g;
  const labeledPosixPattern =
    /\b(?:root|path|dir|directory|cwd|workspace|repo)\s*:\s+(\/[^\r\n`]+)/gi;
  const clean = (root: string) => {
    const trimmedRoot = root.trim();
    const agentLoopIndex = trimmedRoot.search(/[\\/]\.agentloop(?:[\\/]|$)/);
    const trimmed = (agentLoopIndex === -1 ? trimmedRoot : trimmedRoot.slice(0, agentLoopIndex))
      .trim()
      .replace(/[.,;]+$/, '');
    return !trimmed || trimmed.startsWith('//') || trimmed.includes('://') ? '' : trimmed;
  };
  const addRoot = (raw: string) => {
    const cleaned = clean(raw);
    if (cleaned) roots.add(cleaned);
  };

  for (const match of value.matchAll(windowsPattern)) {
    addRoot(match[1]);
  }
  for (const match of value.matchAll(posixPattern)) {
    addRoot(match[1]);
  }
  for (const match of value.matchAll(labeledWindowsPattern)) {
    addRoot(match[1]);
  }
  for (const match of value.matchAll(labeledPosixPattern)) {
    addRoot(match[1]);
  }

  return [...roots];
}

export function redactLocalRoots(value: string, roots: string[], replacement = '[git-root]') {
  let redacted = value;
  const variants = [...new Set([...roots, ...inferredAgentLoopRoots(value)].flatMap(pathVariants))]
    .filter(Boolean)
    .sort((left, right) => right.length - left.length);

  for (const root of variants) {
    redacted = redacted.split(root).join(replacement);
  }

  return redacted;
}

export function redactJsonValue<T>(value: T, roots: string[], replacement = '[git-root]'): T {
  if (typeof value === 'string') {
    return redactLocalRoots(value, roots, replacement) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactJsonValue(item, roots, replacement)) as T;
  }
  if (value !== null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return value;
    }
    const redacted: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      Object.defineProperty(redacted, key, {
        value: redactJsonValue(entry, roots, replacement),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return redacted as T;
  }
  return value;
}
