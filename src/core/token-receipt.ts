import type { ContextBudgetSummary } from './context-budget.js';
import {
  escapeMarkdownProse,
  singleLineInlineCode as inlineCode,
} from './markdown-format.js';

export type AgentLoopTokenReceipt = {
  heuristic: 'chars-divided-by-four';
  estimatedBroadContextTokens: number;
  estimatedCompactContextTokens: number;
  estimatedAgentLoopOverheadTokens: number;
  estimatedGrossContextReductionTokens: number;
  estimatedNetContextReductionTokens: number;
  warning: string;
  savingsCommand: string;
  note: string;
};

function safeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normalizeNonNegativeSafeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(Math.trunc(value), Number.MAX_SAFE_INTEGER);
}

export function estimateHeuristicTokens(value: string) {
  if (typeof value !== 'string' || !value) return 0;
  return Math.ceil(value.length / 4);
}

export function buildTokenReceipt(input: {
  contextBudget: ContextBudgetSummary;
  agentLoopOutput: string;
}): AgentLoopTokenReceipt {
  const broad = normalizeNonNegativeSafeInt(input.contextBudget.estimatedFileListTokens);
  const compact = normalizeNonNegativeSafeInt(input.contextBudget.estimatedResumePackTokens);
  const overhead = normalizeNonNegativeSafeInt(estimateHeuristicTokens(input.agentLoopOutput));
  const grossReduction = broad - compact;
  const netReduction = grossReduction - overhead;
  const warning =
    broad === 0
      ? 'No changed-file context to compact yet.'
      : netReduction > 0
        ? 'AgentLoopKit estimates this compact evidence path saves context for this repo state.'
        : 'AgentLoopKit may cost more context than it avoids for this repo state. Use compact output or narrow scope.';
  return {
    heuristic: 'chars-divided-by-four',
    estimatedBroadContextTokens: broad,
    estimatedCompactContextTokens: compact,
    estimatedAgentLoopOverheadTokens: overhead,
    estimatedGrossContextReductionTokens: grossReduction,
    estimatedNetContextReductionTokens: netReduction,
    warning,
    savingsCommand: safeString(input.contextBudget.savingsCommand),
    note: 'Token estimates use a transparent character-count heuristic, not a provider tokenizer or billing meter.',
  };
}

export function renderTokenReceiptMarkdown(receipt: AgentLoopTokenReceipt) {
  return `## Token Receipt

- Heuristic: ${inlineCode(safeString(receipt.heuristic))}
- Broad context estimate: ${inlineCode(String(receipt.estimatedBroadContextTokens))}
- Compact context estimate: ${inlineCode(String(receipt.estimatedCompactContextTokens))}
- AgentLoopKit overhead: ${inlineCode(String(receipt.estimatedAgentLoopOverheadTokens))}
- Gross context reduction: ${inlineCode(String(receipt.estimatedGrossContextReductionTokens))}
- Net context reduction: ${inlineCode(String(receipt.estimatedNetContextReductionTokens))}
- Compact command: ${inlineCode(safeString(receipt.savingsCommand))}
- Warning: ${escapeMarkdownProse(safeString(receipt.warning))}
- Note: ${escapeMarkdownProse(safeString(receipt.note))}
`;
}
