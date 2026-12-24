import { Command } from 'commander';
import { evaluateReady } from '../../core/ready.js';
import { redactJsonValue, redactLocalRoots } from '../../core/redaction.js';
import { loadWorkspaceForJsonCommand } from '../json-errors.js';

export function readyCommand() {
  return new Command('ready')
    .description('Check whether local agent work is ready for review')
    .option('--strict', 'exit non-zero when readiness is blocked')
    .option(
      '--allow-soft-spots',
      'treat unresolved blocking soft spots as a warning instead of a failure',
    )
    .option('--json', 'print machine-readable output')
    .option('--redact-paths', 'redact local absolute paths in public output')
    .action(
      async (options: {
        strict?: boolean;
        allowSoftSpots?: boolean;
        json?: boolean;
        redactPaths?: boolean;
      }) => {
        const workspace = await loadWorkspaceForJsonCommand(process.cwd(), options.json);
        if (!workspace) return;
        const result = await evaluateReady({
          cwd: workspace.cwd,
          config: workspace.config,
          allowSoftSpots: options.allowSoftSpots,
        });
        if (options.json) {
          const payload =
            options.redactPaths === true ? redactJsonValue(result, [workspace.cwd]) : result;
          console.log(JSON.stringify(payload, null, 2));
        } else {
          console.log(
            options.redactPaths === true
              ? redactLocalRoots(result.markdown, [workspace.cwd])
              : result.markdown,
          );
        }
        if (options.strict && result.status !== 'ready') {
          process.exitCode = 1;
        }
      },
    );
}
