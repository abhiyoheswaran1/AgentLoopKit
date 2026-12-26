import { describe, expect, test } from 'vitest';
import {
  copyTemplateDirectory,
  readTemplate,
  renderTemplateString,
} from '../src/core/template-renderer.js';

describe('template renderer', () => {
  test('replaces simple placeholders', () => {
    expect(renderTemplateString('Hello {{ name }}.', { name: 'AgentLoopKit' })).toBe(
      'Hello AgentLoopKit.',
    );
  });

  test('leaves unknown placeholders visible', () => {
    expect(renderTemplateString('{{ known }} {{ unknown }}', { known: 'ok' })).toBe(
      'ok {{ unknown }}',
    );
  });

  test('ignores inherited Object.prototype properties', () => {
    expect(renderTemplateString('{{ constructor }} {{ toString }}', { name: 'ok' })).toBe(
      '{{ constructor }} {{ toString }}',
    );
  });

  test('rejects template paths that escape the templates directory', async () => {
    await expect(readTemplate('../package.json')).rejects.toThrow(/escapes templates directory/i);
    await expect(copyTemplateDirectory('../src', '/tmp/should-not-exist')).rejects.toThrow(
      /escapes templates directory/i,
    );
  });
});
