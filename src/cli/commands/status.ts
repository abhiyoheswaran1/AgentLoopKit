import { Command } from 'commander';
import { loadAgentLoopWorkspace } from '../../core/config.js';
import { AgentLoopError, ConfigError } from '../../core/errors.js';
import { getAgentLoopStatus, toBriefStatusJson } from '../../core/status.js';
import { printAgentLoopJsonError } from '../json-errors.js';

export function statusCommand() {
  return new Command('status')
    .description('Show active task, latest verification, dirty files, and next action')
    .option('--json', 'print machine-readable output')
    .option('--brief', 'print compact human output; with --json, compact machine-readable output')
    .option('--redact-paths', 'redact local absolute paths in public output')
    .action(async (options: { json?: boolean; brief?: boolean; redactPaths?: boolean }) => {
      let workspace: Awaited<ReturnType<typeof loadAgentLoopWorkspace>>;
      try {
        workspace = await loadAgentLoopWorkspace(process.cwd());
      } catch (error) {
        if (options.json && error instanceof ConfigError) {
          printAgentLoopJsonError(error);
          return;
        }
        throw error;
      }
      let result: Awaited<ReturnType<typeof getAgentLoopStatus>>;
      try {
        result = await getAgentLoopStatus({
          cwd: workspace.cwd,
          config: workspace.config,
          redactPaths: options.redactPaths === true,
        });
      } catch (error) {
        if (options.json && error instanceof AgentLoopError) {
          printAgentLoopJsonError(error);
          return;
        }
        throw error;
      }
      if (options.json) {
        console.log(JSON.stringify(options.brief ? toBriefStatusJson(result) : result, null, 2));
      } else if (options.brief) {
        console.log(result.brief);
      } else {
        console.log(result.markdown);
      }
    });
}
