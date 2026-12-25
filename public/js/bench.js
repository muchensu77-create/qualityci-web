import { DOC_LABELS, DOC_TYPES } from '/core/constants.js';
import { getPath, showValue } from '/core/fields.js';
import { unitName } from '/core/names.js';
import { h } from './dom.js';

const STATE_WORDS = { ok: '，对得上', bad: '，对不上', missing: '，缺', na: '' };
const MEND_STEP = 420;
const CHOICES = { risk: ['高', '中', '低'], flag: ['是', '否'], result: ['通过', '不通过'], decision: ['批准', '驳回', '要求修改'], status: ['已批准', '草稿'] };
const ARROWS = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };

const readable = (cell) => cell.text || (cell.state === 'missing' ? '缺' : '');
const hasReading = (cell) => cell.state !== 'na' || Boolean(cell.text);

function cellClass(cell, index, { first, last }) {
  const note = cell.text ? ' note' : '';
  if (cell.state === 'na') return `${index > first && index < last ? 'cell through' : 'cell blank'}${note}`;
  const place = first === last ? ' alone' : index === first ? ' head' : index === last ? ' tail' : '';
  return `cell ${cell.state}${place}`;
}

function cellLabel(row, type, cell) {
  const waiver = cell.waiver ? `，豁免 ${cell.waiver.id}` : '';
  return `${DOC_LABELS[type]} ${row.label} ${readable(cell)}${STATE_WORDS[cell.state]}${waiver}${cell.line ? `，第 ${cell.line} 行` : ''}`;
}

function documentName(check, type) {
  if (type === 'CHANGE') return { id: check.change.id, revision: check.change.revision };
  const doc = check.impact.documents.find((item) => item.docType === type);
  return { id: doc?.doc, revision: doc?.rev };
}

const sameCells = (a, b) => Object.keys(a.cells).every((type) => ['text', 'line', 'state'].every((key) => a.cells[type][key] === b.cells[type][key]));

export function createBench(check, { onCell, onDocument, onEdit, caseOf, mended = [] }) {
  const { columns } = check.matrix;
  let rows = check.matrix.rows;
  let editing = false;
  // 断过又对上的行。画成整根红绳，看得出是接好的。
  let knotted = new Set(mended);
  const heads = new Map();
  const cells = new Map();
  const lines = new Map();
  const body = h('tbody');

  function paintHead(type, shown) {
    const { id, revision } = documentName(shown, type);
    const broken = shown.matrix.rows.filter((row) => row.cells[type].state === 'bad').length;
    heads.get(type).replaceChildren(
      h('b', {}, DOC_LABELS[type]),
      h('span', { className: 'ids' }, h('span', {}, id ?? '没有这份文件'),
        revision || broken ? h('span', {}, revision ? `${revision} 版` : '') : '',
        broken ? h('span', { className: 'count' }, `${broken} 处对不上`) : ''),
    );
  }

  function paintCell(row, type) {
    const node = cells.get(`${row.key}/${type}`);
    const cell = row.cells[type];
    const stations = columns.map((name, index) => (row.cells[name].state === 'na' ? -1 : index)).filter((index) => index >= 0);
    node.className = cellClass(cell, columns.indexOf(type), { first: stations[0], last: stations.at(-1) });
    if (!hasReading(cell)) {
      node.replaceChildren();
      return;
    }
    let reading = node.querySelector('.reading');
    if (!reading) {
      reading = h('button', { type: 'button', className: 'reading', tabIndex: -1 });
      node.replaceChildren(reading);
    }
    reading.replaceChildren(readable(cell), cell.waiver ? h('small', {}, `豁免 ${cell.waiver.id}`) : '');
    reading.classList.toggle('long', readable(cell).length > 12);
    reading.classList.toggle('open', editing && Boolean(cell.edit));
    reading.disabled = editing && !cell.edit;
    reading.setAttribute('aria-label', cellLabel(row, type, cell));
  }

  function paintRow(row, was) {
    const roped = knotted.has(row.key);
    for (const type of columns) {
      paintCell(row, type);
      if (roped && was?.cells[type].state === 'bad' && row.cells[type].state === 'ok') cells.get(`${row.key}/${type}`).classList.add('joined');
    }
    lines.get(row.key).classList.toggle('roped', roped || row.status === 'bad');
  }

  function build(before = new Map()) {
    cells.clear();
    lines.clear();
    body.replaceChildren();
    let group = rows[0]?.group;
    for (const row of rows) {
      if (row.group !== group) {
        group = row.group;
        body.append(h('tr', { className: 'group' }, h('th', {}, group), columns.map(() => h('td'))));
      }
      const line = h('tr', {}, h('th', { scope: 'row' }, row.label), columns.map((type) => {
        const node = h('td', { data: { row: row.key, type } });
        cells.set(`${row.key}/${type}`, node);
        return node;
      }));
      lines.set(row.key, line);
      body.append(line);
      paintRow(row, before.get(row.key));
    }
    rove();
  }

  const headRow = h('tr', {}, h('td', { className: 'corner' }), columns.map((type) => {
    const open = h('button', { type: 'button', tabIndex: -1, onclick: () => onDocument(type) });
    heads.set(type, open);
    return h('th', { className: 'sheet', scope: 'col' }, open);
  }));
  const element = h('div', { className: 'bench-scroll' },
    h('table', { className: 'bench' },
      h('caption', { className: 'sr-only' }, '6 份文件逐项对照，用方向键在格子间移动'),
      h('colgroup', {}, h('col', { className: 'labels' }), columns.map(() => h('col'))),
      h('thead', {}, headRow), body));

  // 整张台面只占一个 Tab 位，里面用方向键走。
  const track = () => [[...heads.values()], ...rows.map((row) => columns.map((type) => cells.get(`${row.key}/${type}`).querySelector('button:not(:disabled)')))];

  function rove(target = null) {
    const buttons = [...element.querySelectorAll('button')];
    const next = target ?? buttons.find((item) => item.tabIndex === 0 && !item.disabled)
      ?? element.querySelector('.bad button:not(:disabled)') ?? buttons[0];
    for (const item of buttons) item.tabIndex = item === next ? 0 : -1;
    return next;
  }

  element.addEventListener('keydown', (event) => {
    const step = ARROWS[event.key];
    if (!step || event.target.tagName !== 'BUTTON') return;
    event.preventDefault();
    const grid = track();
    let y = grid.findIndex((line) => line.includes(event.target));
    let x = grid[y].indexOf(event.target);
    do {
      y += step[0];
      x += step[1];
    } while (grid[y] && x >= 0 && x < columns.length && !grid[y][x]);
    const next = grid[y]?.[x];
    if (next) rove(next).focus();
  });

  function openEditor(row, type) {
    const { edit } = row.cells[type];
    const node = cells.get(`${row.key}/${type}`);
    const raw = showValue(edit.kind, getPath(caseOf(), edit.path));
    const shown = row.key.startsWith('unit:') ? unitName(raw) : raw;
    const label = `${DOC_LABELS[type]} ${row.label}`;
    const choices = CHOICES[edit.kind];
    let closed = false;
    const close = (raw) => {
      if (closed) return;
      closed = true;
      node.replaceChildren();
      paintCell(row, type);
      if (raw !== null && raw.trim() !== shown) onEdit(edit, raw);
      rove(cells.get(`${row.key}/${type}`)?.querySelector('button') ?? null)?.focus({ preventScroll: true });
    };
    const input = choices
      ? h('select', { 'aria-label': label }, [...new Set([shown, ...choices])].map((name) => h('option', { value: name, selected: name === shown }, name || '没写')))
      : h('input', { type: 'text', value: shown, 'aria-label': label, inputMode: edit.kind === 'number' ? 'decimal' : 'text' });
    input.className = 'editor';
    if (choices) input.addEventListener('change', () => close(input.value));
    input.addEventListener('blur', () => close(input.value));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        // 不拦的话，这一下回车会接着按到刚拿到焦点的格子上，又把输入框打开。
        event.preventDefault();
        close(input.value);
      } else if (event.key === 'Escape') {
        event.stopPropagation();
        close(null);
      }
    });
    node.replaceChildren(input);
    input.focus();
    input.select?.();
  }

  // 同一项有好几行时，先开对不上的那一行。
  // 从最要紧的那处断口改起，先看规格，再看日期和引用；都对得上的，从作业指导书的上限改起。
  function editFirst() {
    for (const kind of ['maximum', 'minimum', 'target', 'unit', 'revision_date', 'reference']) {
      for (const row of rows.filter((item) => item.key.split(':')[0] === kind)) {
        const type = DOC_TYPES.find((name) => row.cells[name].state === 'bad' && row.cells[name].edit);
        if (type) return openEditor(row, type);
      }
    }
    const row = rows.find((item) => item.key.startsWith('maximum:') && item.cells.SOP.edit);
    return row && openEditor(row, 'SOP');
  }

  body.addEventListener('click', (event) => {
    const node = event.target.closest('.reading')?.closest('td');
    if (!node) return;
    const row = rows.find((item) => item.key === node.dataset.row);
    if (editing) openEditor(row, node.dataset.type);
    else onCell(row, node.dataset.type);
  });

  function remember() {
    for (const row of rows) if (row.status === 'bad') knotted.add(row.key);
  }

  function update(next, trial = false) {
    const sameRows = next.matrix.rows.length === rows.length && next.matrix.rows.every((row, index) => row.key === rows[index].key);
    const before = new Map(rows.map((row) => [row.key, row]));
    if (trial) remember();
    else knotted = new Set(mended);
    rows = next.matrix.rows;
    if (sameRows) for (const row of rows) paintRow(row, before.get(row.key));
    else build(before);
    for (const type of columns) paintHead(type, next);
    rove();
  }

  // 复跑后从上到下逐条接回断线。
  async function mend(next) {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    remember();
    mended = [...knotted];
    for (const row of next.matrix.rows) {
      const index = rows.findIndex((item) => item.key === row.key);
      if (index < 0 || sameCells(row, rows[index])) continue;
      const was = rows[index];
      rows = rows.map((item, at) => (at === index ? row : item));
      paintRow(row, was);
      if (!still) await new Promise((resolve) => { setTimeout(resolve, MEND_STEP); });
    }
    update(next);
  }

  function focusRule(rule) {
    for (const row of rows) {
      const related = rule && row.rules.includes(rule);
      lines.get(row.key).classList.toggle('dim', Boolean(rule) && !related);
      lines.get(row.key).classList.toggle('lit', Boolean(related));
    }
  }

  function setEditing(on) {
    editing = on;
    element.classList.toggle('editing', on);
    for (const row of rows) for (const type of columns) paintCell(row, type);
    rove();
  }

  // 窄屏装不下 6 列，打开时直接停在第一份对不上的文件上；都对得上的，停在刚改过的那份上。
  function showFirstBreak() {
    const broken = columns.find((type) => rows.some((row) => row.cells[type].state === 'bad')) ?? check.repair?.changes[0]?.docType;
    if (!broken || element.scrollWidth <= element.clientWidth) return;
    element.scrollLeft = heads.get(broken).parentElement.offsetLeft - headRow.firstElementChild.offsetWidth - 24;
  }

  build();
  for (const type of columns) paintHead(type, check);
  return { element, update, mend, focusRule, setEditing, editFirst, showFirstBreak };
}
