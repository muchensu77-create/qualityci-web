import { DOC_LABELS, GATE_LABELS } from '/core/constants.js';
import { evaluateCase } from '/core/check.js';
import { listFields, readValue, setPath, showValue } from '/core/fields.js';
import { unitName } from '/core/names.js';
import { spaced } from '/core/normalize.js';
import { button, h, showError } from './dom.js';

export function countFailed(check) {
  const failed = check.rules.filter((item) => item.status !== 'PASS').length;
  return failed ? `7 条里 ${failed} 条没过` : '';
}

// 出题只在页面里算，用的是和正式核对同一份规则，不存记录。
export function createTrial({ check, caseData, onChange, onExit, onLeave }) {
  let edits = [];
  let current = structuredClone(caseData);
  const element = h('section', { className: 'dock trial', hidden: true, 'aria-label': '换你出题' });

  function rebuild() {
    current = structuredClone(caseData);
    for (const { path, value } of edits) setPath(current, path, value);
    const outcome = edits.length ? evaluateCase(current) : null;
    paint(outcome ?? check);
    onChange(outcome);
  }

  function describe(path) {
    const fields = listFields(caseData);
    const field = fields.find((item) => item.path === path);
    const cited = field.group?.startsWith('引用') ? field.group : '';
    // 单位存的可能是代号，写给人看的是“颗”。
    const say = field.label === '单位' ? unitName : (text) => text;
    return { name: spaced(`${DOC_LABELS[field.docType]}${cited}${field.label}`), before: say(field.raw ?? (showValue(field.kind, field.value) || '空')), say };
  }

  function editRow({ path, kind, value }) {
    const { name, before, say } = describe(path);
    return h('li', {}, `${name} ${before} 改成 ${say(showValue(kind, value) || '空')}`,
      button('还原', () => {
        edits = edits.filter((item) => item.path !== path);
        rebuild();
      }, { className: 'plain', 'aria-label': `还原${name}` }));
  }

  // 出题改的数不进修改方案，按钮上说清楚，免得以为方案是照改过的数出的。
  function leaveLabel() {
    const next = check.resolution ? '看修改方案' : '退出';
    return edits.length ? `撤掉改动，${next}` : next;
  }

  function leave() {
    stop();
    onLeave();
  }

  function paint(outcome) {
    const { gate } = outcome;
    element.replaceChildren(
      h('p', { className: 'outcome', 'aria-live': 'polite', data: { gate } }, h('b', {}, GATE_LABELS[gate]), countFailed(outcome)),
      h('ul', { className: 'tried' }, edits.map(editRow)),
      edits.length > 1 ? button('全部还原', () => {
        edits = [];
        rebuild();
      }) : '',
      button(leaveLabel(), leave, { className: 'button main' }),
    );
  }

  function edit({ path, kind }, raw) {
    const { value, error } = readValue(kind, raw);
    if (error) {
      showError(new Error(`${describe(path).name}${error}。`));
      return;
    }
    edits = [...edits.filter((item) => item.path !== path), { path, kind, value }];
    rebuild();
  }

  function start() {
    element.hidden = false;
    paint(check);
  }

  function stop() {
    edits = [];
    current = structuredClone(caseData);
    element.hidden = true;
    onExit();
  }

  return { element, edit, start, stop, caseOf: () => current, edits: () => edits };
}
