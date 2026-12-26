import { describe, it, expect } from 'vitest';
import { analyzeContract, makeSoftSpotId, hasBlockingSoftSpots, toHardenJson, renderSoftSpotsText } from '../../src/core/harden.js';

describe('harden engine skeleton', () => {
  it('builds deterministic ids', () => {
    expect(makeSoftSpotId('placeholder', 'Non-Goals', 0)).toBe('placeholder:non-goals:0');
  });
  it('returns an empty array for an already-hardened contract', () => {
    const md = [
      '## Problem Statement', 'Real problem.',
      '## Non-Goals', '- No SaaS',
      '## Assumptions', '- Vitest is the snapshot primitive',
      '## Files or Areas Not to Touch', '- Published tarballs',
      '## Acceptance Criteria', '- `npm test` passes',
    ].join('\n');
    expect(analyzeContract(md)).toEqual([]);
  });
});

describe('placeholder rule', () => {
  it('emits a placeholder spot per unresolved review-critical section', () => {
    const md = ['## Acceptance Criteria', '- Add acceptance criteria before implementation starts.'].join('\n');
    expect(analyzeContract(md).some((s) => s.type === 'placeholder')).toBe(true);
  });
});

describe('unbounded-scope rule', () => {
  it('flags empty Files-Not-To-Touch as blocking unbounded-scope', () => {
    const md = ['## Files or Areas Not to Touch', '- None recorded yet.'].join('\n');
    const spots = analyzeContract(md);
    expect(spots.some((s) => s.type === 'unbounded-scope' && s.severity === 'blocking')).toBe(true);
  });
});

describe('unstated-assumption rule', () => {
  it('flags empty Assumptions as advisory for a feature task', () => {
    const md = ['- Task type: feature', '## Assumptions', '- None recorded yet.'].join('\n');
    const spots = analyzeContract(md);
    expect(spots.some((s) => s.type === 'unstated-assumption' && s.severity === 'advisory')).toBe(true);
  });
});

describe('untestable-acceptance rule', () => {
  it('flags an acceptance line with no verifiable predicate', () => {
    const md = ['## Acceptance Criteria', '- The feature works well'].join('\n');
    expect(analyzeContract(md).some((s) => s.type === 'untestable-acceptance')).toBe(true);
  });

  it('does not flag an acceptance line that names a command', () => {
    const md = ['## Acceptance Criteria', '- `npm test` passes'].join('\n');
    expect(analyzeContract(md).some((s) => s.type === 'untestable-acceptance')).toBe(false);
  });

  it('flags a vague acceptance line that only substring-matches a proof verb', () => {
    const md = ['## Acceptance Criteria', '- The design surpasses expectations'].join('\n');
    expect(analyzeContract(md).some((s) => s.type === 'untestable-acceptance')).toBe(true);
  });
});

describe('section boundary at `###` subheadings (FIX 1)', () => {
  it('does not treat a `### Notes` subheading + prose inside Acceptance Criteria as soft spots', () => {
    const md = [
      '## Problem Statement', 'Real problem.',
      '## Non-Goals', '- No SaaS',
      '## Assumptions', '- Vitest is the snapshot primitive',
      '## Files or Areas Not to Touch', '- Published tarballs',
      '## Acceptance Criteria',
      '- `npm test` passes',
      '### Notes',
      'This is just explanatory prose that happens to follow the criteria list.',
    ].join('\n');
    const spots = analyzeContract(md);
    expect(spots.some((s) => s.type === 'untestable-acceptance')).toBe(false);
    expect(spots).toEqual([]);
  });
});

describe('section boundary is fence-aware (FIX F2)', () => {
  it('does not truncate at a `###` line inside a fenced code block, flags the real trailing criterion, and never flags the fence delimiter itself', () => {
    const md = [
      '## Acceptance Criteria',
      '- `npm test` passes',
      '- Example response for `GET /status` is shown below:',
      '```',
      '### Example heading',
      'GET /status returns 200',
      '```',
      '- The feature works well',
      '## Files or Areas Not to Touch',
      '- src/legacy',
    ].join('\n');

    const spots = analyzeContract(md);
    // Only the real trailing criterion is untestable — neither the fence
    // delimiters nor the fenced snippet body lines (including `### Example
    // heading`) may be treated as acceptance criteria.
    expect(spots).toEqual([
      {
        id: 'untestable-acceptance:acceptance-criteria:2',
        type: 'untestable-acceptance',
        section: 'Acceptance Criteria',
        question: '"The feature works well" has no checkable predicate — what command or observable output proves it?',
        severity: 'blocking',
      },
    ]);
  });

  it('ignores multi-line fenced code blocks inside Non-Goals and Acceptance Criteria for contradictions', () => {
    const md = [
      '## Non-Goals',
      '- No billing changes',
      '```json',
      '{ "service": "authentication", "mode": "legacy" }',
      '```',
      '## Acceptance Criteria',
      '- `npm test` passes for authentication flow',
      '~~~~text',
      '### Example billing payload',
      'billing summary prose without proof hint',
      '~~~~',
      '## Files or Areas Not to Touch',
      '- src/legacy',
    ].join('\n');

    expect(analyzeContract(md)).toEqual([]);
  });

  it('still bounds a section at a real, non-fenced `### Notes` subheading (earlier fix intent preserved)', () => {
    const md = [
      '## Acceptance Criteria',
      '- `npm test` passes',
      '### Notes',
      'Prose that must not leak into the criteria list.',
    ].join('\n');
    expect(analyzeContract(md).some((s) => s.type === 'untestable-acceptance')).toBe(false);
  });
});

describe('contradiction rule', () => {
  it('flags a contradiction between acceptance and non-goals', () => {
    const md = [
      '## Non-Goals', '- No authentication changes',
      '## Acceptance Criteria', '- New authentication flow works',
    ].join('\n');
    expect(analyzeContract(md).some((s) => s.type === 'contradiction' && s.severity === 'blocking')).toBe(true);
  });

  it('does not flag contradictions on common English function or qualifier words', () => {
    const md = [
      '## Non-Goals', '- Do not modify existing CLI flags without review',
      '## Acceptance Criteria', '- Existing `npm test` suite passes without errors',
      '## Files or Areas Not to Touch', '- src/legacy',
    ].join('\n');
    expect(analyzeContract(md)).toEqual([]);
  });

  it('still flags contradictions on domain terms like caching', () => {
    const md = [
      '## Non-Goals', '- Skip caching layer for now',
      '## Acceptance Criteria', '- Caching returns 200 within 50ms',
      '## Files or Areas Not to Touch', '- src/legacy',
    ].join('\n');
    expect(analyzeContract(md)).toEqual([
      {
        id: 'contradiction:acceptance-criteria:0',
        type: 'contradiction',
        section: 'Acceptance Criteria',
        question: 'Acceptance criterion "Caching returns 200 within 50ms" overlaps Non-Goals on "caching" — which one wins?',
        severity: 'blocking',
      },
    ]);
  });
});

describe('acceptanceLines strips the (verified by: ...) tag before rule evaluation (FIX 3)', () => {
  it('drops tag-only acceptance lines instead of emitting an empty untestable-acceptance spot', () => {
    const md = [
      '## Acceptance Criteria',
      '- (verified by: test)',
      '- `npm test` passes',
      '## Files or Areas Not to Touch',
      '- src/legacy',
    ].join('\n');
    expect(analyzeContract(md)).toEqual([]);
  });

  it('still flags a line as untestable when its only proof hint lived in the tag', () => {
    // "perf2" contains a digit, which would satisfy PROOF_HINTS if the raw,
    // tagged line were evaluated. After stripping the tag, "The app feels
    // fast" has no checkable predicate and must be flagged.
    const md = ['## Acceptance Criteria', '- The app feels fast (verified by: perf2)'].join('\n');
    const spots = analyzeContract(md);
    expect(spots.some((s) => s.type === 'untestable-acceptance')).toBe(true);
  });

  it('does not flag untestable-acceptance when the criterion text itself has a proof hint, even though a tag is present', () => {
    const md = ['## Acceptance Criteria', '- `npm test` passes (verified by: test)'].join('\n');
    expect(analyzeContract(md).some((s) => s.type === 'untestable-acceptance')).toBe(false);
  });

  it('does not raise a contradiction purely from tokens inside the (verified by: ...) tag', () => {
    // The Non-Goals line shares "export"/"pipeline" only with the tag key
    // ("export-pipeline-check"), not with the criterion's own text ("New CSV
    // download completes"). Once the tag is stripped, there is no overlap.
    const md = [
      '## Non-Goals', '- Skip legacy export pipeline',
      '## Acceptance Criteria', '- New CSV download completes (verified by: export-pipeline-check)',
    ].join('\n');
    expect(analyzeContract(md).some((s) => s.type === 'contradiction')).toBe(false);
  });
});

describe('rendering and blocking summary', () => {
  it('summarises blocking vs advisory counts', () => {
    const md = ['- Task type: feature', '## Assumptions', '- None recorded yet.',
      '## Files or Areas Not to Touch', '- None recorded yet.'].join('\n');
    const spots = analyzeContract(md);
    expect(hasBlockingSoftSpots(spots)).toBe(true);
    const json = toHardenJson(spots);
    expect(json.blocking).toBeGreaterThanOrEqual(1);
    expect(json.advisory).toBeGreaterThanOrEqual(1);
    expect(renderSoftSpotsText(spots)).toContain('blocking');
  });

  it('renders a clean report when there are no soft spots', () => {
    expect(renderSoftSpotsText([])).toContain('No soft spots');
    expect(hasBlockingSoftSpots([])).toBe(false);
  });
});
