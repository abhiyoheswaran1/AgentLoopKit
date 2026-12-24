# AgentFlight Review Passport

Readiness: Ready for review
Next action: Share the Review Passport and handoff packet for scoped review.

## Summary

- Task: Dogfood Baseframe Verify suite and merge-gate Action on AgentLoopKit
- Session: af-20261224-075718-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentloo
- Changed files: 5
- Risk: high
- Verification: 4 passed, 2 failed
- Proof gaps: 0

## Verification

- passed: npm run typecheck (exit 0)
- passed: npm run lint (exit 0)
- passed: npm run build (exit 0)
- failed: npx vitest run tests/baseframe.test.ts tests/autonomous-dogfood.test.ts tests/public-docs-hygiene.test.ts (exit 1)
- failed: npx vitest run tests/baseframe.test.ts tests/autonomous-dogfood.test.ts tests/public-docs-hygiene.test.ts (exit 1)
- passed: npx vitest run tests/baseframe.test.ts tests/autonomous-dogfood.test.ts tests/public-docs-hygiene.test.ts (exit 0)

## Review Focus

- .github/workflows/baseframe-gate.yml: configuration or CI path; proof current
- eslint.config.js: configuration or CI path; proof current
- .baseframe/config.json: unknown file; proof current
- .agentflight/config.json: AgentFlight project config
- AGENTS.md: docs file

## Proof Gaps

- none

## Baseframe
- Task: agentloopkit-dogfood-baseframe-01
- Readiness: ready_for_review
- Result: .baseframe/evidence/agentloopkit-dogfood-baseframe-01/agentflight-result.json
- Gates: passed npm run typecheck, passed npm run lint, passed npm run build, passed npx vitest run tests/baseframe.test.ts tests/autonomous-dogfood.test.ts tests/public-docs-hygiene.test.ts, skipped projscan doctor --format json, skipped npm test, skipped projscan bug-hunt --format json, skipped projscan preflight --mode before_commit --format json, skipped projscan file src/core/status.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/core/status.ts" --format json, skipped projscan quality-scorecard --format json, skipped projscan file src/core/verification.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/core/verification.ts" --format json, skipped projscan assess --mode fix-first --format json
## Artifacts

- passport-json: .agentflight/reports/af-20261224-075718-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentloo-review-passport.json
- passport-markdown: .agentflight/reports/af-20261224-075718-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentloo-review-passport.md
- handoff: .agentflight/reports/af-20261224-075718-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentloo-handoff.md
- report: .agentflight/reports/af-20261224-075718-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentloo-proof.md
- replay: .agentflight/reports/af-20261224-075718-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentloo-replay.html
- resume: .agentflight/reports/af-20261224-075718-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentloo-resume.md
- baseframe-result: .baseframe/evidence/agentloopkit-dogfood-baseframe-01/agentflight-result.json

## Integrity

- Hash algorithm: sha256
- Fingerprint: df145c862bc3af8734c28fd99f1f8aa1d31bba65fb713b80267431a9c83f5f75

Local only: no upload, no telemetry, no automatic PR comment.
