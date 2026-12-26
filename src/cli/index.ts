import { Command, CommanderError } from 'commander';
import { initCommand } from './commands/init.js';
import { doctorCommand } from './commands/doctor.js';
import { createTaskCommand } from './commands/create-task.js';
import { verifyCommand } from './commands/verify.js';
import { handoffCommand, summarizeCommand } from './commands/summarize.js';
import { installAgentCommand } from './commands/install-agent.js';
import { listTemplatesCommand } from './commands/list-templates.js';
import { versionCommand } from './commands/version.js';
import { statusCommand } from './commands/status.js';
import { nextCommand } from './commands/next.js';
import { startCommand } from './commands/start.js';
import { taskCommand } from './commands/task.js';
import { completionCommand } from './commands/completion.js';
import { checkGatesCommand } from './commands/check-gates.js';
import { reportCommand } from './commands/report.js';
import { badgeCommand } from './commands/badge.js';
import { artifactsCommand } from './commands/artifacts.js';
import { policyCommand } from './commands/policy.js';
import { ciSummaryCommand } from './commands/ci-summary.js';
import { releaseNotesCommand } from './commands/release-notes.js';
import { releaseCheckCommand } from './commands/release-check.js';
import { releaseProofCommand } from './commands/release-proof.js';
import { npmStatusCommand } from './commands/npm-status.js';
import { mcpServerCommand } from './commands/mcp-server.js';
import { shipCommand } from './commands/ship.js';
import { preparePrCommand } from './commands/prepare-pr.js';
import { intentCommand, runsCommand, showRunCommand } from './commands/runs.js';
import { maintainerCheckCommand } from './commands/maintainer-check.js';
import { reviewContextCommand } from './commands/review-context.js';
import { upgradeHarnessCommand } from './commands/upgrade-harness.js';
import { schemastoreCommand } from './commands/schemastore.js';
import { githubCommand } from './commands/github.js';
import { explainDiffCommand } from './commands/explain-diff.js';
import { resumePackCommand } from './commands/resume-pack.js';
import { guardCommand } from './commands/guard.js';
import { contextCommand } from './commands/context.js';
import { readyCommand } from './commands/ready.js';
import { hardenCommand } from './commands/harden.js';
import { loopCommand } from './commands/loop.js';
import { getPackageVersion } from '../core/version.js';
import { OutputPathError } from '../core/artifacts.js';
import { AgentLoopError } from '../core/errors.js';
import { printAgentLoopJsonError, printOutputPathJsonError } from './json-errors.js';
import {
  isJsonOutputInvocation,
  shouldShowWorkHint,
  stripWorkHintFlag,
  WORK_HINT_LINE,
} from './work-hint.js';

const program = new Command();

program
  .name('agentloop')
  .description('A drop-in engineering loop for software agents.')
  .version(getPackageVersion(), '-V, --version', 'print CLI version');

program.addCommand(initCommand());
program.addCommand(doctorCommand());
program.addCommand(createTaskCommand());
program.addCommand(verifyCommand());
program.addCommand(summarizeCommand());
program.addCommand(handoffCommand());
program.addCommand(statusCommand());
program.addCommand(nextCommand());
program.addCommand(startCommand());
program.addCommand(reviewContextCommand());
program.addCommand(contextCommand());
program.addCommand(explainDiffCommand());
program.addCommand(resumePackCommand());
program.addCommand(guardCommand());
program.addCommand(readyCommand());
program.addCommand(hardenCommand());
program.addCommand(loopCommand());
program.addCommand(checkGatesCommand());
program.addCommand(shipCommand());
program.addCommand(preparePrCommand());
program.addCommand(runsCommand());
program.addCommand(showRunCommand());
program.addCommand(intentCommand());
program.addCommand(maintainerCheckCommand());
program.addCommand(reportCommand());
program.addCommand(badgeCommand());
program.addCommand(artifactsCommand());
program.addCommand(upgradeHarnessCommand());
program.addCommand(schemastoreCommand());
program.addCommand(githubCommand());
program.addCommand(ciSummaryCommand());
program.addCommand(releaseNotesCommand());
program.addCommand(releaseCheckCommand());
program.addCommand(releaseProofCommand());
program.addCommand(npmStatusCommand());
program.addCommand(mcpServerCommand());
program.addCommand(policyCommand());
program.addCommand(taskCommand());
program.addCommand(installAgentCommand());
program.addCommand(listTemplatesCommand());
program.addCommand(completionCommand());
program.addCommand(versionCommand());

const rawArgs = process.argv.slice(2);
const { args: strippedArgs, disabledByFlag } = stripWorkHintFlag(rawArgs);
const parsedArgv = [...process.argv.slice(0, 2), ...strippedArgs];

program
  .parseAsync(parsedArgv)
  .then(() => {
    if (
      shouldShowWorkHint({
        args: rawArgs,
        env: process.env,
        exitCode: process.exitCode,
        disabledByFlag,
      })
    ) {
      console.log(WORK_HINT_LINE);
    }
  })
  .catch((error: unknown) => {
    if (!(error instanceof CommanderError) && isJsonOutputInvocation(rawArgs)) {
      if (error instanceof OutputPathError) {
        printOutputPathJsonError(error);
        return;
      }
      if (error instanceof AgentLoopError) {
        printAgentLoopJsonError(error);
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      printAgentLoopJsonError(new AgentLoopError(message));
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error(`agentloop: ${message}`);
    process.exitCode = 1;
  });
