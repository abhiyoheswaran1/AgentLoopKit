import path from 'node:path';
import { resolveOutputArtifactPath } from './artifacts.js';
import { SUPPORTED_AGENTS } from './constants.js';
import {
  assertNotSymbolicLink,
  pathExists,
  readTextIfExists,
  writeFileIfMissing,
  writeTextFile,
} from './file-system.js';
import { readTemplate } from './template-renderer.js';

export type SupportedAgent = (typeof SUPPORTED_AGENTS)[number];
export type AgentInstructionFileStatus = 'created' | 'skipped';
export type AgentsMdStatus = 'created' | 'updated' | 'current';

export function isSupportedAgent(value: string): value is SupportedAgent {
  return (SUPPORTED_AGENTS as readonly string[]).includes(value);
}

const displayNames: Record<SupportedAgent, string> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  'gemini-cli': 'Gemini CLI',
  'github-copilot-cli': 'GitHub Copilot CLI',
  generic: 'Generic Agent',
};

function resolveAgentInstallPaths(cwd: string, agent: SupportedAgent) {
  const agentFilePath = resolveOutputArtifactPath({
    cwd,
    artifactType: 'agent-instructions',
    requestedPath: path.join('.agentloop', 'agents', `${agent}.md`),
    expectedDir: path.join('.agentloop', 'agents'),
    expectedExtension: '.md',
  });
  const agentsPath = resolveOutputArtifactPath({
    cwd,
    artifactType: 'agents-md',
    requestedPath: 'AGENTS.md',
    expectedDir: '.',
    expectedExtension: '.md',
  });
  return { agentFilePath, agentsPath };
}

async function validateAgentInstallPaths(cwd: string, agent: SupportedAgent) {
  const paths = resolveAgentInstallPaths(cwd, agent);
  await assertNotSymbolicLink(paths.agentFilePath);
  await assertNotSymbolicLink(paths.agentsPath);
  return paths;
}

export async function installAgentInstructions(options: { cwd: string; agent: SupportedAgent }) {
  const { agentFilePath, agentsPath } = await validateAgentInstallPaths(options.cwd, options.agent);
  const content = await readTemplate(`agents/${options.agent}.md`, {
    agentName: displayNames[options.agent],
  });
  const agentFileCreated = await writeFileIfMissing(agentFilePath, content);

  const agentsFileExisted = await pathExists(agentsPath);
  const existing = await readTextIfExists(agentsPath);
  const marker = `<!-- agentloopkit-agent:${options.agent} -->`;
  let agentsMdStatus: AgentsMdStatus = 'current';
  if (!existing.includes(marker)) {
    const block = `

${marker}
## AgentLoopKit: ${displayNames[options.agent]}

- Agent instructions: .agentloop/agents/${options.agent}.md
- Read AGENTLOOP.md before changing code.
- Use task contracts, verification reports, and handoff summaries.
<!-- /agentloopkit-agent:${options.agent} -->
`;
    await writeTextFile(
      agentsPath,
      existing ? `${existing.trimEnd()}\n${block}` : block.trimStart(),
    );
    agentsMdStatus = agentsFileExisted ? 'updated' : 'created';
  }

  return {
    agentFilePath,
    agentsPath,
    agentFileStatus: agentFileCreated ? 'created' : 'skipped',
    agentsMdStatus,
  };
}

export async function installAllAgentInstructions(options: { cwd: string }) {
  for (const agent of SUPPORTED_AGENTS) {
    await validateAgentInstallPaths(options.cwd, agent);
  }
  const results = [];
  for (const agent of SUPPORTED_AGENTS) {
    results.push(await installAgentInstructions({ cwd: options.cwd, agent }));
  }
  return results;
}
