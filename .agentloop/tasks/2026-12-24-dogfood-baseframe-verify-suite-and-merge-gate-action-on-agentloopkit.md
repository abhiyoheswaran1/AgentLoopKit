# Dogfood Baseframe Verify suite and merge-gate Action on AgentLoopKit

- Created date: 2026-12-24
- Task type: feature
- Status: in-progress

## Problem Statement
caution: watch: 5 proof-backed action(s), projected risk delta +12

## Desired Outcome
Define scoped AgentLoopKit work for: Dogfood Baseframe Verify suite and merge-gate Action on AgentLoopKit

## Constraints
- Use ProjScan assessment .baseframe/evidence/agentloopkit-dogfood-baseframe-01/projscan-assessment.json as risk input.
- Do not treat ProjScan as a source of complete acceptance criteria.
- Keep work inside allowed paths unless a human updates the task scope.

## Non-Goals
- Do not import ProjScan or AgentFlight internals.

## Assumptions
- ProjScan verdict: caution
- Repository type: TypeScript repository (Vitest; pnpm)

## Likely Files or Areas
- package.json
- src/core/status.ts
- src/core/verification.ts
- .baseframe/config.json
- .veris/config.json
- .veris/.gitignore
- .agentflight/config.json
- eslint.config.js
- .github/workflows/baseframe-gate.yml
- AGENTS.md

## Files or Areas Not to Touch
- pnpm-lock.yaml

## Acceptance Criteria
- Typecheck, lint, build, dogfood tests, and baseframe-gate.yml pass with exit code 0

## Verification Commands
- npm run typecheck
- npm run lint
- npm run build
- npx vitest run tests/baseframe.test.ts tests/autonomous-dogfood.test.ts tests/public-docs-hygiene.test.ts
- projscan doctor --format json
- npm test
- projscan bug-hunt --format json
- projscan preflight --mode before_commit --format json
- projscan file src/core/status.ts --format json
- projscan simulate --plan "Reduce the risk behind Hotspot src/core/status.ts" --format json
- projscan quality-scorecard --format json
- projscan file src/core/verification.ts --format json
- projscan simulate --plan "Reduce the risk behind Hotspot src/core/verification.ts" --format json
- projscan assess --mode fix-first --format json

## Post-Verification Gates
- No post-verification gate recorded. Use this for commands that need a fresh AgentLoop verification report.

## Implementation Plan
- Inspect relevant files before editing.
- Keep changes focused on this contract.
- Record any architecture decision in DECISIONS.md.

## Risk Notes
- [warning] Install lifecycle script present: prepublishOnly Files: package.json. Suggested action: Address "Install lifecycle script present: prepublishOnly" with the smallest change that removes the finding.
- [warning] Resolve preflight supply-chain signal Files: package.json. Suggested action: Close the preflight blocker or document the required manual sign-off.
- [warning] Resolve preflight doctor signal Files: package.json. Suggested action: Close the preflight blocker or document the required manual sign-off.
- [warning] Hotspot src/core/status.ts Files: src/core/status.ts. Suggested action: Reduce the risk behind "Hotspot src/core/status.ts" with one focused extraction or test first.
- [warning] Hotspot src/core/verification.ts Files: src/core/verification.ts. Suggested action: Reduce the risk behind "Hotspot src/core/verification.ts" with one focused extraction or test first.
- Review first: package.json - Install lifecycle script present: prepublishOnly; The package manifest defines "prepublishOnly": "node scripts/prepublish-check.mjs && npm run typecheck && npm test && npm run build". Install lifecycle scripts execute during dependency installation and are a common supply-chain execution path; verify this script before release or install.; Resolve preflight supply-chain signal; Supply-chain gate flags supply-chain-lifecycle-prepublishOnly: Install lifecycle script present: prepublishOnly; Resolve preflight doctor signal; Health warning on changed file: Install lifecycle script present: prepublishOnly
- Review first: src/core/status.ts - Hotspot src/core/status.ts; This file concentrates churn, complexity, issue, or ownership risk and deserves a bounded review before broad changes.
- Review first: src/core/verification.ts - Hotspot src/core/verification.ts; This file concentrates churn, complexity, issue, or ownership risk and deserves a bounded review before broad changes.

## Rollback Notes
Revert changes made for this task and regenerate Baseframe evidence if scope changes.

## Handoff Requirements
- Summarize files changed.
- Include verification commands and results.
- State unverified areas honestly.
- Include risks, rollback notes, and reviewer checklist.
