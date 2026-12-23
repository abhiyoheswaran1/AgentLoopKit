import { loadAgentLoopWorkspace } from '../core/config.js';
import type { AgentLoopConfig, AgentLoopWorkspace } from '../core/config.js';
import { OutputPathError } from '../core/artifacts.js';
import { BaseframeArtifactError } from '../core/baseframe.js';
import { AgentLoopError, ConfigError } from '../core/errors.js';

export class CliOptionError extends AgentLoopError {
  constructor(
    message: string,
    code: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message, code);
    this.name = 'CliOptionError';
  }
}

export function printAgentLoopJsonError(error: AgentLoopError) {
  const details =
    error instanceof CliOptionError || error instanceof BaseframeArtifactError ? error.details : {};
  console.log(
    JSON.stringify(
      {
        error: {
          code: error.code,
          message: error.message,
          ...details,
        },
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
}

export async function loadConfigForJsonCommand(
  cwd: string,
  json: boolean | undefined,
): Promise<AgentLoopConfig | undefined> {
  const workspace = await loadWorkspaceForJsonCommand(cwd, json);
  return workspace?.config;
}

export async function loadWorkspaceForJsonCommand(
  cwd: string,
  json: boolean | undefined,
): Promise<AgentLoopWorkspace | undefined> {
  try {
    return await loadAgentLoopWorkspace(cwd);
  } catch (error) {
    if (json && error instanceof ConfigError) {
      printAgentLoopJsonError(error);
      return undefined;
    }
    throw error;
  }
}

export function validateOutRequiresWrite(options: {
  out?: string;
  write?: boolean;
  json?: boolean;
}) {
  if (!options.out || options.write) return true;
  const error = new CliOptionError('--out requires --write.', 'OUT_REQUIRES_WRITE', {
    option: 'out',
    requiredOption: 'write',
    requestedPath: options.out,
  });

  if (options.json) {
    printAgentLoopJsonError(error);
    return false;
  }

  throw error;
}

export function printOutputPathJsonError(error: OutputPathError) {
  console.log(
    JSON.stringify(
      {
        error: {
          code: error.code,
          message: error.message,
          artifactType: error.artifactType,
          requestedPath: error.requestedPath,
          expectedDir: error.expectedDir,
          expectedExtension: error.expectedExtension,
          reason: error.reason,
        },
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
}
