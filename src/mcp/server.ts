import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { AgentLoopError } from '../core/errors.js';
import { callMcpTool, listMcpTools } from '../core/mcp-tools.js';
import { redactLocalRoots } from '../core/redaction.js';
import { getPackageVersion } from '../core/version.js';

const INVALID_PARAMS_ERROR_CODES = new Set([
  'MCP_UNKNOWN_TOOL',
  'MCP_INVALID_ARGUMENTS',
  'RUN_ID_INVALID',
  'RUN_NOT_FOUND',
  'RUN_INTENT_FILE_INVALID',
  'POLICY_NOT_FOUND',
  'CONTEXT_HANDLE_UNSUPPORTED',
  'CONTEXT_HANDLE_EMPTY',
]);

function toMcpError(error: unknown, cwd: string): McpError {
  if (error instanceof McpError) return error;
  if (error instanceof AgentLoopError) {
    const code = INVALID_PARAMS_ERROR_CODES.has(error.code)
      ? ErrorCode.InvalidParams
      : ErrorCode.InternalError;
    return new McpError(code, redactLocalRoots(error.message, [cwd]));
  }
  return new McpError(ErrorCode.InternalError, 'AgentLoopKit MCP tool execution failed.');
}

export async function startAgentLoopMcpServer(options: { cwd: string }) {
  const server = new Server(
    {
      name: 'agentloopkit',
      version: getPackageVersion(),
    },
    {
      capabilities: {
        tools: {},
      },
      instructions:
        'Read-only AgentLoopKit server. Exposes local task contracts, policies, policy template status, verification reports, ship reports, artifact inventory metadata, run ledger summaries and details, file intent matches, maintainer reviewability checks, gate status, handoffs, status, next action, start briefings, context budgets, context handle inventories, context packs, and context source-handle expansion. It does not run verification commands, read env file contents, call external APIs, upload files, or mutate repository files.',
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: listMcpTools(),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      return await callMcpTool({
        cwd: options.cwd,
        name: request.params.name,
        arguments: request.params.arguments,
      });
    } catch (error) {
      throw toMcpError(error, options.cwd);
    }
  });

  await server.connect(new StdioServerTransport());
}
