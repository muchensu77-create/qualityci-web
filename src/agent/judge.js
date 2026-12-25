import { cautionsOf } from '../core/cautions.js';
import { affectedSteps, gateOf, runRules } from '../core/rules.js';
import { parseJson } from './bundle.js';

export function run({ case_json: text }) {
  const caseData = parseJson(text);
  if (!caseData) return { verdict: '' };
  const { event } = caseData;
  const rules = runRules(caseData);
  return {
    verdict: JSON.stringify({
      caseId: caseData.case_id, stage: caseData.stage_no, title: event.change_summary || affectedSteps(event).join('、') || '未写变更内容',
      change: { id: event.event_id, revision: event.revision, approvedAt: event.approved_at }, gate: gateOf(rules), rules, cautions: cautionsOf(caseData),
    }),
  };
}
