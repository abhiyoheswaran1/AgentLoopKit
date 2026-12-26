export class AgentLoopError extends Error {
  constructor(
    message: string,
    public readonly code = 'AGENTLOOP_ERROR',
  ) {
    super(message);
    this.name = 'AgentLoopError';
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
    };
  }
}

export class ConfigError extends AgentLoopError {
  constructor(message: string) {
    super(message, 'CONFIG_ERROR');
    this.name = 'ConfigError';
  }
}
