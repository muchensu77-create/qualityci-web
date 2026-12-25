import { partsOf } from '../core/parse.js';
import { getPath, readValue } from '../core/fields.js';
import { draftOn, placeEdits } from '../core/plan.js';
import { fileChanges } from '../core/recheck.js';
import { applyResolution } from '../core/resolve.js';
import { parseJson, toBundle } from './bundle.js';
import { dated } from './dated.js';
import { ROLES, tally } from './opinions.js';

// 演示案例用备好的方案；用户自己的文件现拟，有要人定的先问。
function makePlan({ case: caseData, sources, check }, answers, { today, random }) {
  const { resolution, matrix } = check;
  if (!resolution) return null;
  if (resolution.changes) return { id: resolution.id, changes: resolution.changes, hold: resolution.hold, open: [], answers };
  const { changes, open, hold, problem } = draftOn(matrix, caseData, sources, { answers, today });
  if (open.length || problem || !changes.length) return { id: null, changes: [], hold: null, open, answers, problem };
  const id = Array.from({ length: 8 }, () => Math.floor(random() * 16).toString(16)).join('').toUpperCase();
  return { id: `RES-${id}`, changes, hold, open: [], answers };
}

// 试着改几格：在对照台上找到那一格，换上新值。没说是哪份文件的，用现在对不上的那一份，再没有就接着上一处的文件。
function tryOn({ case: caseData, sources, check }, edits) {
  const problems = [];
  let lastType = null;
  const tried = edits.flatMap(({ docType: named, label, to }) => {
    const rows = check.matrix.rows.filter((row) => row.label === label);
    const broken = (row) => Object.keys(row.cells).filter((type) => row.cells[type].state === 'bad');
    const alone = named ? null : rows.find((item) => broken(item).length === 1);
    const type = named ?? (alone ? broken(alone)[0] : lastType);
    const row = alone ?? (type && (rows.find((item) => item.cells[type].state === 'bad') ?? rows.find((item) => item.cells[type].edit)));
    lastType = type;
    const { edit, line } = row?.cells[type] ?? {};
    if (!edit?.path.startsWith('documents.')) {
      problems.push(type ? `这份文件里没有${label}这一格可以试` : `没说清是哪份文件的${label}`);
      return [];
    }
    const { value, error } = readValue(edit.kind, to);
    if (error) problems.push(`${label}${error}`);
    return error ? [] : [{ docType: type, row: row.key, label, line, path: edit.path, from: getPath(caseData, edit.path) ?? null, to: value }];
  });
  const changes = placeEdits(sources, tried).map((item) => ({ ...item, path: item.path.replace(/^documents\.\d+\./, '') }));
  return { tried: changes, problems };
}

export function run({ turn: turnText, outcome }, { now = Date.now(), random = Math.random } = {}) {
  const turn = parseJson(turnText, {});
  const found = parseJson(outcome);
  if (!found?.check) return { draft: '', next_text: '', next_parts: '' };
  const today = new Date(now + 8 * 3600e3).toISOString().slice(0, 10);
  // 自由格式的文件改完不再请豆包重读，直接用改好的字段。
  const apply = (plan) => {
    const next = applyResolution(found.case, found.sources, plan);
    const parts = Object.entries(partsOf(next.case)).filter(([type]) => found.model?.[type]);
    return { next_text: toBundle(next.sources), next_parts: parts.length ? JSON.stringify(Object.fromEntries(parts)) : '' };
  };
  const none = { next_text: '', next_parts: '' };
  if (turn.kind === 'try') {
    const { tried, problems } = tryOn(found, turn.edits);
    return { draft: JSON.stringify({ tried, problems }), ...(tried.length && !problems.length ? apply({ changes: tried }) : none) };
  }
  if (turn.kind === 'sign') {
    const saved = parseJson(turn.from.plan_json);
    const opinions = tally(turn.opinions, turn.signed);
    const agreed = Boolean(saved?.changes?.length) && ROLES.every((role) => opinions[role] === '同意');
    const plan = agreed ? dated(saved, today) : saved;
    return { draft: JSON.stringify({ plan, opinions, agreed }), ...(agreed ? apply({ changes: fileChanges(plan.changes) }) : none) };
  }
  if (!['demo', 'upload', 'choose'].includes(turn.kind)) return { draft: JSON.stringify({ plan: parseJson(turn.from?.plan_json) }), ...none };
  const plan = makePlan(found, turn.answers ?? {}, { today, random });
  return { draft: JSON.stringify({ plan }), ...(plan?.changes.length ? apply(plan) : none) };
}
