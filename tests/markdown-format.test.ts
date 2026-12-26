import { describe, expect, test } from 'vitest';
import { escapeMarkdownProse, inlineCode } from '../src/core/markdown-format.js';

describe('markdown formatting helpers', () => {
  test('wraps inline code with single backticks when content has no backticks', () => {
    expect(inlineCode('src/index.ts')).toBe('`src/index.ts`');
  });

  test('uses longer delimiters when content contains backticks', () => {
    expect(inlineCode('src/weird`path.ts')).toBe('``src/weird`path.ts``');
    expect(inlineCode('node -e "console.log(`ok`)"')).toBe('``node -e "console.log(`ok`)"``');
  });

  test('pads content that starts or ends with a backtick or space', () => {
    expect(inlineCode('`leading')).toBe('`` `leading ``');
    expect(inlineCode('trailing`')).toBe('`` trailing` ``');
    expect(inlineCode(' spaced ')).toBe('`  spaced  `');
  });

  test('keeps angle brackets inside inline command prose readable', () => {
    expect(escapeMarkdownProse('Run `agentloop intent <file>` before review.')).toBe(
      'Run `agentloop intent <file>` before review.',
    );
  });

  test('keeps underscores inside inline command prose readable', () => {
    expect(escapeMarkdownProse('Call `agentloop_latest_handoff` from MCP.')).toBe(
      'Call `agentloop_latest_handoff` from MCP.',
    );
  });

  test('escapes leading blockquote markers without escaping every greater-than sign', () => {
    expect(escapeMarkdownProse('> quoted\nx > y')).toBe('\\> quoted\nx > y');
  });

  test('escapes stray and mismatched backticks outside matched inline-code spans', () => {
    expect(escapeMarkdownProse('Fix `foo')).toBe('Fix \\`foo');
    expect(escapeMarkdownProse('``foo`')).toBe('\\`\\`foo\\`');
    expect(escapeMarkdownProse('Use ``foo `bar` baz`` and `ok`')).toBe(
      'Use ``foo `bar` baz`` and `ok`',
    );
  });

  test('escapes HTML tag and comment openers while preserving comparisons and inline code', () => {
    expect(escapeMarkdownProse('<img src=x onerror=alert(1)>')).toBe(
      '\\<img src=x onerror=alert\\(1\\)>',
    );
    expect(escapeMarkdownProse('<a href="x">link</a>')).toBe('\\<a href="x">link\\</a>');
    expect(escapeMarkdownProse('<!-- hidden -->')).toBe('\\<\\!-- hidden -->');
    expect(escapeMarkdownProse('x < y and x > y')).toBe('x < y and x > y');
    expect(escapeMarkdownProse('Run `agentloop intent <file>` with x < y.')).toBe(
      'Run `agentloop intent <file>` with x < y.',
    );
  });
});
