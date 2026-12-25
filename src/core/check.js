import { cautionsOf } from './cautions.js';
import { affectedSteps, gateOf, impactOf, runRules } from './rules.js';
import { buildMatrix } from './matrix.js';
import { proposeResolution } from './resolve.js';

export function evaluateCase(caseData) {
  const rules = runRules(caseData);
  const matrix = buildMatrix(caseData);
  return {
    caseId: caseData.case_id,
    title: caseData.event.change_summary || affectedSteps(caseData.event).join('、') || '未写变更内容',
    stage: caseData.stage_no,
    change: { id: caseData.event.event_id, revision: caseData.event.revision, approvedAt: caseData.event.approved_at, risk: caseData.event.risk_level },
    gate: gateOf(rules),
    impact: impactOf(caseData),
    rules,
    cautions: cautionsOf(caseData),
    matrix,
    resolution: proposeResolution(caseData, rules, matrix),
  };
}
