export function longestBacktickRun(value: string) {
  const runs = value.match(/`+/g) ?? [];
  return runs.reduce((longest, run) => Math.max(longest, run.length), 0);
}

export function inlineCode(content: string) {
  const fence = '`'.repeat(Math.max(1, longestBacktickRun(content) + 1));
  const needsPadding =
    content.startsWith('`') ||
    content.endsWith('`') ||
    content.startsWith(' ') ||
    content.endsWith(' ');
  return `${fence}${needsPadding ? ` ${content} ` : content}${fence}`;
}

export function singleLineInlineCode(content: string) {
  return inlineCode(content.replace(/\r/g, '\\r').replace(/\n/g, '\\n'));
}

function escapeMarkdownText(content: string) {
  return content
    .replace(/\\/g, '\\\\')
    .replace(/^(\s*)>/gm, '$1\\>')
    .replace(/<(?:(?=[A-Za-z!?/])|(?=[^>\s\n]*[:@]))/g, '\\<')
    .replace(/([[\]()*_{}#+!|`~])/g, '\\$1')
    .replace(/^(\s*)([-=])/gm, '$1\\$2')
    .replace(/^(\s*)(\d+)\./gm, '$1$2\\.');
}

export function escapeMarkdownProse(content: string) {
  let escaped = '';
  let cursor = 0;

  while (cursor < content.length) {
    const tickStart = content.indexOf('`', cursor);
    if (tickStart === -1) {
      escaped += escapeMarkdownText(content.slice(cursor));
      break;
    }

    let tickEnd = tickStart;
    while (tickEnd < content.length && content[tickEnd] === '`') tickEnd += 1;
    const fenceLength = tickEnd - tickStart;

    let search = tickEnd;
    let closeStart = -1;
    let closeEnd = -1;
    while (search < content.length) {
      const nextTick = content.indexOf('`', search);
      if (nextTick === -1) break;
      if (/\r?\n[ \t]*\r?\n/.test(content.slice(search, nextTick))) break;
      let nextEnd = nextTick;
      while (nextEnd < content.length && content[nextEnd] === '`') nextEnd += 1;
      if (nextEnd - nextTick === fenceLength) {
        closeStart = nextTick;
        closeEnd = nextEnd;
        break;
      }
      search = nextEnd;
    }

    if (closeStart !== -1) {
      escaped += escapeMarkdownText(content.slice(cursor, tickStart));
      escaped += content.slice(tickStart, closeEnd);
      cursor = closeEnd;
    } else {
      escaped += escapeMarkdownText(content.slice(cursor, tickEnd));
      cursor = tickEnd;
    }
  }

  return escaped;
}

export function fencedCodeBlock(info: string, content: string) {
  const safeInfo = info.replace(/[`\r\n]/g, '');
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(content) + 1));
  return `${fence}${safeInfo}
${content}
${fence}`;
}
