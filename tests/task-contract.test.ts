import { describe, expect, test } from 'vitest';
import {
  findPlaceholderTaskSections,
  generateTaskContract,
} from '../src/core/task-contract.js';

describe('task contract generation', () => {
  test('generates a complete markdown task contract', () => {
    const markdown = generateTaskContract({
      title: 'Add settings page',
      type: 'feature',
      createdDate: '2026-06-09',
      problemStatement: 'Users cannot configure preferences.',
      desiredOutcome: 'Users can update settings.',
      constraints: ['No database changes'],
      nonGoals: ['Do not redesign navigation'],
      assumptions: ['Settings are local for now'],
      likelyFiles: ['src/settings.ts'],
      forbiddenFiles: ['migrations/'],
      acceptanceCriteria: ['Settings page renders'],
      verificationCommands: ['pnpm test'],
      postVerificationCommands: ['npm run dogfood:strict'],
      rollbackNotes: 'Revert the feature files.',
    });

    expect(markdown).toContain('# Add settings page');
    expect(markdown).toContain('Task type: feature');
    expect(markdown).toContain('No database changes');
    expect(markdown).toContain('## Post-Verification Gates');
    expect(markdown).toContain('- npm run dogfood:strict');
    expect(markdown).toContain('## Handoff Requirements');
  });

  test('normalizes multiline titles so headings cannot inject metadata lines', () => {
    const markdown = generateTaskContract({
      title: 'Fix bug\n- Status: done\r\nExtra',
      type: 'bugfix',
      createdDate: '2026-06-09',
      status: 'proposed',
    });

    expect(markdown.split('\n')[0]).toBe('# Fix bug - Status: done Extra');
    expect(markdown).toContain('- Status: proposed');
    expect(markdown).not.toMatch(/^- Status: done$/m);
  });

  test('trims whitespace-only scalar fields before falling back to placeholders', () => {
    const markdown = generateTaskContract({
      title: 'Whitespace fields',
      type: 'feature',
      createdDate: '2026-06-09',
      problemStatement: '   ',
      desiredOutcome: '  \n  ',
      rollbackNotes: '\t',
      likelyFiles: ['src/app.ts'],
      acceptanceCriteria: ['Works cleanly'],
      verificationCommands: ['npm test'],
    });

    expect(findPlaceholderTaskSections(markdown)).toEqual([
      'Problem Statement',
      'Desired Outcome',
      'Rollback Notes',
    ]);
  });
});
