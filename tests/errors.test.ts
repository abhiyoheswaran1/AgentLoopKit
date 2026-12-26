import { describe, expect, test } from 'vitest';
import { AgentLoopError, ConfigError } from '../src/core/errors.js';

describe('errors', () => {
  test('serializes name, code, and message for AgentLoopError and ConfigError', () => {
    const base = JSON.parse(JSON.stringify(new AgentLoopError('boom', 'MY_CODE')));
    expect(base).toEqual({
      name: 'AgentLoopError',
      code: 'MY_CODE',
      message: 'boom',
    });

    const config = JSON.parse(JSON.stringify(new ConfigError('bad config')));
    expect(config).toEqual({
      name: 'ConfigError',
      code: 'CONFIG_ERROR',
      message: 'bad config',
    });
  });
});
