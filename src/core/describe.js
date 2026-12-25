import { DOC_LABELS, GATE_LABELS } from './constants.js';
import { spaced } from './normalize.js';

// 断口最多的那份文件，就是没跟上变更的那份。还判不了的规则不算。
function laggards({ columns, rows }, rules) {
  const judged = new Set(rules.filter((item) => item.status === 'CONTRADICTED').map((item) => item.rule));
  const counts = columns.filter((type) => type !== 'CHANGE')
    .map((type) => ({ type, count: rows.filter((row) => row.cells[type].state === 'bad' && row.rules.some((rule) => judged.has(rule))).length }));
  const most = Math.max(...counts.map((item) => item.count));
  const behind = counts.filter((item) => item.count === most).map((item) => DOC_LABELS[item.type]);
  return most > 0 && behind.length <= 2 ? behind : [];
}

// 几条规则等的是同一份文件时，只留说得最全的那一句。
export function withoutRepeats(summaries) {
  const waits = summaries.map((text) => (text.endsWith('没法核对。') ? Object.values(DOC_LABELS).filter((label) => text.includes(label)) : null));
  const covers = (a, b) => b.every((label) => a.includes(label));
  return summaries.filter((text, i) => {
    if (!waits[i]) return summaries.indexOf(text) === i;
    return !waits.some((other, j) => other && j !== i && covers(other, waits[i]) && (j < i || !covers(waits[i], other)));
  });
}

export function describeCheck({ gate, rules, matrix }) {
  if (gate === 'CLEAR') return `${GATE_LABELS.CLEAR}。`;
  const behind = laggards(matrix, rules);
  const lead = behind.length ? spaced(`${behind.join('、')}没跟上这次变更。`) : '';
  return lead + withoutRepeats(rules.filter((item) => item.status !== 'PASS').map((item) => item.summary)).join('');
}

const bigrams = (text) => {
  const clean = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return new Set(Array.from({ length: Math.max(clean.length - 1, 0) }, (_, i) => clean.slice(i, i + 2)));
};

export function searchTerms(query, terms, limit = 3) {
  const wanted = bigrams(query);
  const lowered = query.toLowerCase();
  return terms
    .map((term) => {
      const named = [term.title, ...term.aliases].some((name) => lowered.includes(name.toLowerCase()));
      const body = bigrams(`${term.title}${term.aliases.join('')}${term.text}`);
      const shared = [...wanted].filter((gram) => body.has(gram)).length;
      return { term, score: (named ? 10 : 0) + shared / Math.max(wanted.size, 1) };
    })
    .filter(({ score }) => score >= 0.34)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ term }) => term);
}
