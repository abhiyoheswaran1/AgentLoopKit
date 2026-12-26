import { describe, expect, test } from 'vitest';
import { listItems, sectionContent } from '../src/core/markdown-sections.js';

describe('markdown section helpers', () => {
  test('ignores matching headings inside fenced code blocks', () => {
    const markdown = [
      '# Doc',
      '',
      '```md',
      '## Risk Notes',
      '- fake item',
      '```',
      '',
      '## Risk Notes',
      '- real item',
    ].join('\n');

    expect(sectionContent(markdown, 'Risk Notes')).toBe('- real item');
  });

  test('does not truncate sections on headings inside differing-length fenced code blocks', () => {
    const markdown = [
      '## Notes',
      'Before fence.',
      '````md',
      '```',
      '## Fake Heading',
      '### Fake Subheading',
      '```',
      '````',
      'After fence.',
      '## Next',
      'Other body.',
    ].join('\n');

    expect(sectionContent(markdown, 'Notes')).toBe(
      [
        'Before fence.',
        '````md',
        '```',
        '## Fake Heading',
        '### Fake Subheading',
        '```',
        '````',
        'After fence.',
      ].join('\n'),
    );
  });

  test('terminates sections on non-fenced # and ### headings', () => {
    const markdownWithSubheading = [
      '## Notes',
      '- top item',
      '### Detail',
      '- nested item',
    ].join('\n');
    expect(sectionContent(markdownWithSubheading, 'Notes')).toBe('- top item');

    const markdownWithTopHeading = ['## Notes', 'Body text', '# New Document', 'Outside'].join(
      '\n',
    );
    expect(sectionContent(markdownWithTopHeading, 'Notes')).toBe('Body text');
  });

  test('listItems skips list-like lines inside fenced code blocks', () => {
    const section = [
      '- real one',
      '```diff',
      '- removed line',
      '```',
      '~~~yaml',
      '- yaml entry',
      '~~~',
      '-   ',
      '- real two',
    ].join('\r\n');

    expect(listItems(section)).toEqual(['real one', 'real two']);
  });
});
