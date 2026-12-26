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

    expect(parsed.route).toBe('GET: /api/v1');
    expect(parsed.nested.file).toBe('[git-root]\\src\\index.ts');
    expect(parsed.nested.posixFile).toBe('[git-root]/src/index.ts');
    expect(parsed.nested.items[0]).toBe('Endpoint: /api/v1/health');
    expect(parsed.nested.items[1]).toBe(42);
    expect(parsed.nested.items[2]).toBe(true);
    expect(parsed.nested.items[3]).toBeNull();
    expect(serialized).not.toContain('C:\\\\Users\\\\dev\\\\repo');
    expect(serialized).not.toContain('C:/Users/dev/repo');
  });

  test('preserves URLs and mid-token slashes on the same line as an AgentLoop path', () => {
    const withUrl =
      'See https://github.com/example/app and /Users/alice/repo/.agentloop/reports/r.md';
    expect(redactLocalRoots(withUrl, [])).toBe(
      'See https://github.com/example/app and [git-root]/.agentloop/reports/r.md',
    );

    const withFraction = 'Step 1/2 in /Users/alice/repo/.agentloop/reports/r.md';
    expect(redactLocalRoots(withFraction, [])).toBe(
      'Step 1/2 in [git-root]/.agentloop/reports/r.md',
    );

    const withUrlAndWinPath =
      'See https://github.com/example/app and D:\\a\\repo\\.agentloop\\reports\\r.md';
    expect(redactLocalRoots(withUrlAndWinPath, [])).toBe(
      'See https://github.com/example/app and [git-root]\\.agentloop\\reports\\r.md',
    );
  });

  test('strips trailing slashes when redacting roots', () => {
    const redacted = redactLocalRoots('/Users/dev/repo and /Users/dev/repo/.agentloop/state.json', [
      '/Users/dev/repo/',
    ]);

    expect(redacted).toBe('[git-root] and [git-root]/.agentloop/state.json');
  });

  test('does not mutate object prototype when redacting a JSON object with an own __proto__ key', () => {
    const input = JSON.parse('{"__proto__":{"path":"/Users/dev/repo/a"}}');
    const result = redactJsonValue(input, ['/Users/dev/repo']);

    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(result, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(result, '__proto__')?.value).toEqual({
      path: '[git-root]/a',
    });
  });
});
