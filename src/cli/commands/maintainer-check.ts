import { Command } from 'commander';
import { AgentLoopError } from '../../core/errors.js';
import {
  renderMaintainerCheckMarkdown,
  runMaintainerCheck,
} from '../../core/maintainer-check.js';
import { loadWorkspaceForJsonCommand, printAgentLoopJsonError } from '../json-errors.js';

export function maintainerCheckCommand() {
  return new Command('maintainer-check')
    .description('Check whether an agent-assisted PR is ready for maintainer review')
    .option('--json', 'print machine-readable output')
    .option('--redact-paths', 'redact local absolute paths in public output')
    .action(async (options: { json?: boolean; redactPaths?: boolean }) => {
      const workspace = await loadWorkspaceForJsonCommand(process.cwd(), options.json);
      if (!workspace) return;
      let result: Awaited<ReturnType<typeof runMaintainerCheck>>;
      try {
        result = await runMaintainerCheck({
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
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(renderMaintainerCheckMarkdown(result));
      }
      if (result.status === 'fail') process.exitCode = 1;
    });
}
