import { describe, expect, test } from 'vitest';
import { redactJsonValue, redactLocalRoots } from '../src/core/redaction.js';

describe('redaction', () => {
  test('redacts Windows root path variants with slash and drive-letter changes', () => {
    const root = 'D:\\a\\AgentLoopKit\\repo';
    const text = [
      'D:\\a\\AgentLoopKit\\repo\\.agentloop\\state.json',
      'D:/a/AgentLoopKit/repo/.agentloop/state.json',
      'd:\\a\\AgentLoopKit\\repo\\.agentloop\\state.json',
      'd:/a/AgentLoopKit/repo/.agentloop/state.json',
    ].join('\n');

    const redacted = redactLocalRoots(text, [root]);

    expect(redacted).toContain('[git-root]\\.agentloop\\state.json');
    expect(redacted).toContain('[git-root]/.agentloop/state.json');
    expect(redacted).not.toContain('D:\\a\\AgentLoopKit\\repo');
    expect(redacted).not.toContain('D:/a/AgentLoopKit/repo');
    expect(redacted).not.toContain('d:\\a\\AgentLoopKit\\repo');
    expect(redacted).not.toContain('d:/a/AgentLoopKit/repo');
  });

  test('infers local roots from absolute AgentLoop artifact paths', () => {
    const text = [
      'Report: D:\\a\\AgentLoopKit\\repo\\.agentloop\\reports\\local-report.md',
      'Handoff: /tmp/agentloopkit/repo/.agentloop/handoffs/local-handoff.md',
    ].join('\n');

    const redacted = redactLocalRoots(text, []);

    expect(redacted).toContain('[git-root]\\.agentloop\\reports\\local-report.md');
    expect(redacted).toContain('[git-root]/.agentloop/handoffs/local-handoff.md');
    expect(redacted).not.toContain('D:\\a\\AgentLoopKit\\repo');
    expect(redacted).not.toContain('/tmp/agentloopkit/repo');
  });

  test('infers local roots from labeled absolute paths', () => {
    const text = [
      'Smoke repo root: D:\\a\\AgentLoopKit\\repo',
      'Smoke real git root: /tmp/agentloopkit/repo',
    ].join('\n');

    const redacted = redactLocalRoots(text, []);

    expect(redacted).toContain('Smoke repo root: [git-root]');
    expect(redacted).toContain('Smoke real git root: [git-root]');
    expect(redacted).not.toContain('D:\\a\\AgentLoopKit\\repo');
    expect(redacted).not.toContain('/tmp/agentloopkit/repo');
  });

  test('preserves external URLs while inferring local roots', () => {
    const text = [
      'Docs: https://github.com/example/app',
      'Report: /tmp/agentloopkit/repo/.agentloop/reports/local-report.md',
    ].join('\n');

    const redacted = redactLocalRoots(text, []);

    expect(redacted).toContain('Docs: https://github.com/example/app');
    expect(redacted).toContain('Report: [git-root]/.agentloop/reports/local-report.md');
    expect(redacted).not.toContain('https:[git-root]');
    expect(redacted).not.toContain('/tmp/agentloopkit/repo');
  });

  test('redactJsonValue preserves valid JSON syntax for colon-slash strings and redacts Windows roots', () => {
    const winRoot = 'C:\\Users\\dev\\repo';
    const input = {
      route: 'GET: /api/v1',
      nested: {
        file: 'C:\\Users\\dev\\repo\\src\\index.ts',
        posixFile: 'C:/Users/dev/repo/src/index.ts',
        items: ['Endpoint: /api/v1/health', 42, true, null],
      },
    };

    const redacted = redactJsonValue(input, [winRoot]);
    const serialized = JSON.stringify(redacted, null, 2);
    const parsed = JSON.parse(serialized);

    expect(parsed.nested.file).toBe('[git-root]\\src\\index.ts');
    expect(parsed.nested.posixFile).toBe('[git-root]/src/index.ts');
    expect(parsed.nested.items[1]).toBe(42);
    expect(parsed.nested.items[2]).toBe(true);
    expect(parsed.nested.items[3]).toBeNull();
    expect(serialized).not.toContain('C:\\\\Users\\\\dev\\\\repo');
    expect(serialized).not.toContain('C:/Users/dev/repo');
  });
});
