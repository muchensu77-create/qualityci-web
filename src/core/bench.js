import { DOC_ABBR, DOC_LABELS } from './constants.js';
import { runRules } from './rules.js';

// 评测数据里写的是缩写，页面上统一叫中文名。
const inPlainNames = (text) => Object.entries(DOC_ABBR).reduce((all, [type, abbr]) => all.replaceAll(abbr, DOC_LABELS[type]), text);

export function applyMutation(baseline, { operations }) {
  const mutated = structuredClone(baseline);
  for (const { op, target, document_id: id, path, value } of operations) {
    const keys = path.split('.');
    const last = keys.pop();
    const start = target === 'event' ? mutated.event : mutated.documents.find((doc) => doc.document_id === id);
    const parent = keys.reduce((node, key) => node[key], start);
    if (op === 'delete') delete parent[last];
    else parent[last] = value;
  }
  return mutated;
}

export function runBench(baseline, mutations) {
  return mutations.map((mutation) => ({
    id: mutation.mutation_id.slice(0, 4),
    description: inPlainNames(mutation.description),
    rules: runRules(applyMutation(baseline, mutation)).map(({ rule, status, summary }) => ({
      rule, status, summary, expected: mutation.expected_rule_statuses[`QCI-${rule}`],
    })),
  }));
}
