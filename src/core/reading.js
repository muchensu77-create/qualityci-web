import { getPath } from './fields.js';
import { identity } from './normalize.js';
import { assembleCase } from './parse.js';
import { sameSpecValue } from './rules.js';
import { verifyAgainstSource } from './verify.js';

function same(path, got, expected) {
  if (Array.isArray(expected)) return Array.isArray(got) && got.map(identity).join() === expected.map(identity).join();
  if (typeof expected !== 'string') return got === expected;
  return path.endsWith('.unit') ? sameSpecValue('unit', got, expected) : identity(got) === identity(expected);
}

// 逐个字段和标准答案比；读错的再看原文核对那一步有没有把它标出来。
export function scoreReading({ type, expected, text }, partial) {
  const node = partial.event ?? partial.document;
  const { case: caseData } = assembleCase({ [type]: partial });
  const checked = verifyAgainstSource(caseData, { [type]: { lines: text.split('\n') } });
  return expected.map(([label, path, value]) => {
    const got = getPath(node, path) ?? null;
    const right = same(path, got, value);
    const flagged = !right && (got === null || checked.some((item) => item.path.endsWith(path) && !item.found));
    return { label, expected: value, got, right, flagged };
  });
}
