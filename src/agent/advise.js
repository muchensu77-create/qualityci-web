import { describeBreaks } from '../core/breaks.js';
import { adviseOn } from '../core/resolve.js';
import { parseJson } from './bundle.js';

// 把前面几步的结果合成一份：案例、原文、7 条结论、对照台、哪里断了、要改什么。
export function run({ files, case_json: caseText, verdict, matrix: matrixText }) {
  const read = parseJson(files);
  const caseData = parseJson(caseText);
  if (!caseData) return { outcome: read ? JSON.stringify({ ...read, parts: undefined }) : '' };
  const matrix = parseJson(matrixText);
  const check = { ...parseJson(verdict), matrix };
  return {
    outcome: JSON.stringify({
      ...read, parts: undefined, case: caseData, check: { ...check, breaks: describeBreaks(check), resolution: adviseOn(caseData, check.rules, matrix) },
    }),
  };
}
