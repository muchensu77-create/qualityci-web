import { buildMatrix } from '../core/matrix.js';
import { parseJson } from './bundle.js';

export function run({ case_json: text }) {
  const caseData = parseJson(text);
  return { matrix: caseData ? JSON.stringify(buildMatrix(caseData)) : '' };
}
