import { DOC_LABELS, DOC_TYPES } from '/core/constants.js';
import { getPath, listFields, readValue, setPath, showValue } from '/core/fields.js';
import { characteristicName } from '/core/names.js';
import { spaced } from '/core/normalize.js';
import { findMissing } from '/core/parse.js';
import { button, h } from './dom.js';

const STATES = { reading: '读取中', extracting: '抽字段', done: '已读', failed: '没读出来' };
const READ_BY = { doubao: '豆包读的', template: '按模板读的', aliases: '按表头读的' };

const sheetTable = (cells) => h('div', { className: 'bench-scroll' }, h('table', { className: 'bench waiting' },
  h('thead', {}, h('tr', {}, DOC_TYPES.map((type) => h('th', { className: 'sheet', scope: 'col' }, h('button', { type: 'button', tabIndex: -1 }, h('b', {}, DOC_LABELS[type])))))),
  h('tbody', {}, h('tr', {}, DOC_TYPES.map((type) => h('td', {}, cells(type)))))));

const COMPARED = [
  ['版本', DOC_TYPES],
  ['修订日期', DOC_TYPES],
  ['受影响工序', ['CHANGE', 'PROCESS_FLOW', 'PFMEA', 'CONTROL_PLAN']],
  ['受影响特性', ['CHANGE', 'PFMEA', 'CONTROL_PLAN', 'SOP', 'INSPECTION_RECORD']],
  ['目标值', ['CONTROL_PLAN', 'SOP', 'INSPECTION_RECORD']],
  ['上下限', ['CONTROL_PLAN', 'SOP', 'INSPECTION_RECORD']],
  ['单位', ['CONTROL_PLAN', 'SOP', 'INSPECTION_RECORD']],
  ['特殊特性的控制', ['PFMEA', 'CONTROL_PLAN']],
  ['引用的版本', ['CONTROL_PLAN', 'SOP', 'INSPECTION_RECORD']],
  ['验证和审批', ['CHANGE']],
];

function emptyCell(type, types) {
  const [first, last] = [types[0], types.at(-1)].map((item) => DOC_TYPES.indexOf(item));
  const index = DOC_TYPES.indexOf(type);
  if (!types.includes(type)) return h('td', { className: index > first && index < last ? 'cell through' : 'cell blank' });
  const place = first === last ? 'alone' : index === first ? 'head' : index === last ? 'tail' : '';
  return h('td', { className: `cell ${place}` }, h('i', { className: 'station' }));
}

export function renderStart(view, { onDemo, onPick }) {
  view.replaceChildren(
    h('div', { className: 'opening' }, h('h1', {}, '工艺改了，这 6 份文件跟上了没有'),
      button('上传文件', () => onPick(null), { className: 'button main' }), button('看焊渣案例', () => onDemo('M001')), button('看卡钳螺栓案例', () => onDemo('K001')), button('看一个日期早了却放行的案例', () => onDemo('M018'))),
    h('div', { className: 'background' },
      h('p', {}, '案例背景 ', h('a', { href: 'https://static.nhtsa.gov/odi/rcl/2024/RMISC-24V152-7847.pdf', target: '_blank', rel: 'noreferrer' }, 'NHTSA 召回 24V152'), '，后桥有焊渣，381,199 辆'),
      h('p', {}, '下载 ', h('a', { href: '/api/samples/M001.xlsx' }, '焊渣示例'), ' ', h('a', { href: '/api/samples/K001.xlsx' }, '卡钳螺栓示例'), ' ', h('a', { href: '/api/samples/prose.xlsx' }, '作业指导书是一段文字的示例'), ' ', h('a', { href: '/api/samples/template.xlsx' }, '空模板'))),
    h('div', { className: 'bench-scroll' }, h('table', { className: 'bench empty' },
      h('colgroup', {}, h('col', { className: 'labels' }), DOC_TYPES.map(() => h('col'))),
      h('thead', {}, h('tr', {}, h('td', { className: 'corner' }), DOC_TYPES.map((type) => h('th', { className: 'sheet', scope: 'col' },
        h('button', { type: 'button', onclick: () => onPick(type) }, h('b', {}, DOC_LABELS[type]), h('span', { className: 'pick' }, '选文件')))))),
      h('tbody', {}, COMPARED.map(([label, types]) => h('tr', {}, h('th', { scope: 'row' }, label), DOC_TYPES.map((type) => emptyCell(type, types))))))),
  );
}

export function renderReading(view, files) {
  const slots = new Map(DOC_TYPES.map((type) => [type, h('div', { className: 'slot' })]));
  const title = h('h1', {}, `正在读 ${files.length} 个文件`);
  view.replaceChildren(h('div', { className: 'opening', 'aria-live': 'polite' }, title), sheetTable((type) => slots.get(type)));
  return function progress({ docType, name, state, by, ms, message }) {
    const done = by ? `${READ_BY[by]}，${ms >= 1000 ? `${(ms / 1000).toFixed(1)} 秒` : `${ms} 毫秒`}` : STATES[state];
    slots.get(docType)?.replaceChildren(
      h('span', { className: 'slot-state', data: { state } }, done), h('span', { className: 'slot-name' }, message ?? name),
    );
  };
}

function control({ kind, value, raw }, props) {
  const shown = raw ?? showValue(kind, value);
  const choices = { risk: ['高', '中', '低'], flag: ['是', '否'], status: ['已批准', '没批准'] }[kind];
  if (choices && value && !choices.includes(shown)) choices.push(shown);
  if (choices) {
    return h('select', props, h('option', { value: '' }, '没写'), choices.map((name) => h('option', { value: name, selected: name === shown }, name)));
  }
  if (kind === 'list' || shown.length > 16) return h('textarea', { ...props, rows: 2 }, shown);
  return h('input', { ...props, type: 'text', value: shown, inputMode: kind === 'number' ? 'decimal' : 'text' });
}

const isBlank = (value) => value === null || (Array.isArray(value) && !value.length);

const headline = (gaps) => (gaps ? `读完了，还缺 ${gaps} 项` : '读完了');

function unknownRow(name, onAssign) {
  const choose = h('select', { 'aria-label': `${name} 是哪类文件`, onchange: (event) => onAssign({ [name]: event.target.value }) },
    h('option', { value: '' }, '选类型'), DOC_TYPES.map((type) => h('option', { value: type }, DOC_LABELS[type])));
  return h('li', { className: 'gap' }, h('b', {}, `${name} 是哪类文件`), choose);
}

export function renderReview(view, draft, { onSubmit, onPick, onAdd, onAssign }) {
  const caseData = structuredClone(draft.case);
  const fields = listFields(draft.case);
  const unfound = new Set(draft.unverified.map((item) => item.path));
  const gaps = findMissing(draft.case);
  const inputs = new Map();
  const gapRows = new Map();

  function change(field, raw, from) {
    const { value, error } = readValue(field.kind, raw);
    const { holder, input } = inputs.get(field.path);
    input.setCustomValidity(error ?? '');
    if (error) return;
    setPath(caseData, field.path, value);
    holder.classList.toggle('changed', JSON.stringify(value) !== JSON.stringify(getPath(draft.case, field.path) ?? null));
    const gap = gapRows.get(field.path);
    for (const twin of [input, gap?.input]) if (twin && twin !== from) twin.value = showValue(field.kind, value);
    gap?.row.classList.remove('wrong');
    refreshGaps();
  }

  const keyOf = (gap) => gap.path ?? `${gap.docType} ${gap.label}`;

  // 改了字段以后重新算缺什么：整行补上了的收起来，新冒出来的加在后面。
  function refreshGaps() {
    const now = findMissing(caseData);
    const left = new Set(now.map(keyOf));
    for (const [key, entry] of gapRows) if (entry.whole && !entry.answered) entry.row.hidden = !left.has(key);
    const added = now.filter((gap) => !gap.places && !gapRows.has(keyOf(gap))).map(gapRow);
    list.append(...added);
    showHeadline();
  }

  const isOpen = ({ row, none, field, answered }) => !row.hidden && !none.checked && !answered && (!field || isBlank(getPath(caseData, field.path)));
  const title = h('h1');
  const list = h('ul', { className: 'gaps' });
  const showHeadline = () => { title.textContent = headline([...gapRows.values()].filter(isOpen).length); };

  function fieldRow(field) {
    const missing = isBlank(field.value);
    const input = control(field, { onchange: (event) => change(field, event.target.value, event.target) });
    const lost = unfound.has(field.path);
    const holder = h('label', { className: ['field', missing && 'missing', lost && 'unfound'].filter(Boolean).join(' ') },
      h('span', {}, field.label, lost ? h('em', {}, '原文没找到') : field.line ? h('span', {}, `第 ${field.line} 行`) : ''), input);
    inputs.set(field.path, { holder, input });
    return holder;
  }

  // 变更内容里的数改的是哪一项，由用户选定后写成要求值。
  function requirementChoice({ places, to }, name, onAnswer) {
    let chosen = null;
    const set = (path, value) => change(fields.find((field) => field.path === path), value, null);
    const value = h('input', { inputMode: 'decimal', value: String(to ?? ''), hidden: to !== null, placeholder: '改到多少', 'aria-label': `${name}，改到多少`, onchange: () => settle() });
    const select = h('select', { 'aria-label': name, onchange: () => settle() }, h('option', { value: '' }, '选一项'),
      places.map((place) => h('option', { value: place.path }, place.name)), h('option', { value: 'unrelated' }, '和规格无关'));
    function settle() {
      if (chosen) set(chosen, '');
      const unrelated = select.value === 'unrelated';
      chosen = unrelated ? null : select.value || null;
      if (chosen) set(chosen, value.value);
      set('event.no_requirement', unrelated ? '是' : '否');
      onAnswer(unrelated || Boolean(chosen && value.value.trim()));
    }
    return h('span', { className: 'choice' }, select, value);
  }

  // 同一个特性在这份文件里换了叫法，由用户指出是哪一行。一行只能对应一个特性。
  const claimed = new Map();

  function renameSelect({ renames, to }, onAnswer) {
    let renamed = null;
    const rename = (path, value) => change(fields.find((field) => field.path === path), value, null);
    return h('select', { 'aria-label': `${characteristicName(to)}对应哪一行`, onchange: (event) => {
      const owner = claimed.get(event.target.value);
      if (owner && owner !== to) {
        event.target.value = renamed ?? '';
        event.target.setCustomValidity(spaced(`这一行已经对应${characteristicName(owner)}`));
        event.target.reportValidity();
        return;
      }
      event.target.setCustomValidity('');
      onAnswer(Boolean(event.target.value));
      if (renamed) {
        rename(renamed, getPath(draft.case, renamed));
        claimed.delete(renamed);
      }
      renamed = event.target.value || null;
      if (renamed) {
        rename(renamed, to);
        claimed.set(renamed, to);
      }
    } }, h('option', { value: '' }, '对应哪一行'), renames.map(({ path, name }) => h('option', { value: path }, `就是“${name}”`)));
  }

  function gapRow(gap) {
    const field = fields.find((item) => item.path === gap.path);
    const whole = gap.label.startsWith('整份');
    const name = spaced(whole ? `缺${DOC_LABELS[gap.docType]}` : field?.raw ? `${DOC_LABELS[gap.docType]}的${gap.label}写的是“${field.raw}”` : gap.places ? `变更内容写的${gap.label}` : `${DOC_LABELS[gap.docType]}缺${gap.label}`) + (gap.written ? `，原文是“${gap.written}”` : '');
    const none = h('input', { type: 'checkbox' });
    const input = field && control(field, { 'aria-label': name, onchange: (event) => change(field, event.target.value, event.target) });
    const entry = { input, none, field, whole: !gap.path && !gap.places, answered: false };
    const answer = (answered) => {
      entry.answered = answered;
      if (answered) none.checked = false;
      row.classList.remove('wrong');
      showHeadline();
    };
    const suggested = input && gap.suggest && h('span', { className: 'choice' }, input, button(`填 ${gap.suggest}`, () => {
      input.value = gap.suggest;
      change(field, gap.suggest, input);
    }));
    const row = h('li', { className: 'gap' }, h('b', {}, name),
      (suggested || input) ?? (gap.places && requirementChoice(gap, name, answer)) ?? (gap.renames && renameSelect(gap, answer)) ?? (whole ? button('选文件', () => onAdd(gap.docType, caseData)) : h('span')),
      h('label', { hidden: Boolean(gap.places) }, none, whole ? '没有这份文件' : field?.raw ? '就按原样核对' : '原文没有'));
    none.addEventListener('change', () => {
      row.classList.remove('wrong');
      showHeadline();
    });
    entry.row = row;
    gapRows.set(keyOf(gap), entry);
    return row;
  }

  function firstOpenGap() {
    return [...gapRows.values()].find(isOpen);
  }

  function submit() {
    const invalid = [...inputs].find(([, { input }]) => !input.checkValidity());
    if (invalid) {
      invalid[1].input.reportValidity();
      return;
    }
    const open = firstOpenGap();
    if (open) {
      open.row.classList.add('wrong');
      (open.input ?? open.row.querySelector('select') ?? open.none).focus();
      return;
    }
    start.disabled = true;
    onSubmit(caseData).finally(() => { start.disabled = false; });
  }

  const start = button('开始核对', submit, { className: 'button main' });
  const columns = DOC_TYPES.map((type) => {
    const own = fields.filter((field) => field.docType === type);
    const groups = [...new Set(own.map((field) => field.group))];
    return h('section', {}, h('h2', {}, DOC_LABELS[type]), h('p', { className: 'file' }, draft.sources[type]?.name ?? '没有这份文件', h('span', {}, READ_BY[draft.readBy[type]] ?? '')),
      groups.flatMap((group) => [group && h('h3', {}, group), ...own.filter((field) => field.group === group).map(fieldRow)]));
  });

  list.append(...(draft.unknown ?? []).map((name) => unknownRow(name, (assign) => onAssign(assign, caseData))), ...gaps.map(gapRow));
  view.replaceChildren(
    h('div', { className: 'review-head' }, title, button('重新选文件', onPick), start),
    draft.notes.length ? h('p', { className: 'notes' }, draft.notes.join(' ')) : '',
    list,
    h('div', { className: 'review' }, columns),
  );
  showHeadline();
}
