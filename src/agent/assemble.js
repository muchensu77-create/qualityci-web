import { assembleCase } from '../core/parse.js';
import { fillSteps } from '../core/scope.js';
import { parseJson } from './bundle.js';

export function run({ files, case_id: caseId, stage }) {
  const read = parseJson(files);
  if (!read || !Object.keys(read.parts).length) return { case_json: '' };
  const { parts, sources, model = {} } = read;
  return { case_json: JSON.stringify(assembleCase(fillSteps(parts, sources, Object.keys(model)), { caseId: caseId || null, stage: stage || 'upload', infer: Boolean(model.CHANGE) }).case) };
}
