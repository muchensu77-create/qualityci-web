import { DOC_ABBR, DOC_LABELS, DOC_TYPES, GATE_LABELS, RISK_LABELS, ROLE_LABELS, STAGE_LABELS, STATUS_LABELS } from './constants.js';
import { awaitsRecord } from './breaks.js';
import { toCsvLine } from './csv.js';
import { pfmeaNote, RECHECK, recordNote } from './recheck.js';

const BOM = '\uFEFF';

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
// Excel 会把这几个字符开头的格子当公式执行。
const safeCell = (value) => (/^[=+\-@\t]/.test(String(value ?? '')) && Number.isNaN(Number(value)) ? `'${value}` : value);

function beijingTime(iso) {
  return new Date(Date.parse(iso) + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
}

function headline(check) {
  const failed = check.rules.filter((item) => item.status !== 'PASS').length;
  if (awaitsRecord(check)) return `先不放行，${RECHECK}`;
  return check.gate === 'CLEAR' ? GATE_LABELS.CLEAR : `${GATE_LABELS.BLOCK}，7 条里 ${failed} 条没过`;
}

function facts(check) {
  const { change } = check;
  return [
    ['变更', `${change.id ?? '未编号'} 第 ${change.revision ?? '?'} 版`],
    ['风险等级', RISK_LABELS[change.risk] ?? '没写'],
    ['批准日期', change.approvedAt ?? '没写'],
    ['阶段', STAGE_LABELS[check.stage] ?? check.stage],
    ['核对时间', beijingTime(check.createdAt)],
    ['核对编号', check.id],
  ];
}

// 规则都对得上也要去办的事。
const cautionRows = (check) => [
  ...(awaitsRecord(check) ? [recordNote(check.repair.changes)] : []), ...(check.cautions ?? []).map((item) => item.text), check.repair && pfmeaNote(check.repair.changes),
].filter(Boolean).map((text) => ['提醒', text]);

const place = ({ docType, doc, rev, line, loc }) => `${DOC_LABELS[docType]} ${doc ?? ''} ${rev ?? ''} 版 ${line ? `第 ${line} 行` : loc ?? ''}`.replace(/\s+/g, ' ');

function planRows(resolution) {
  if (!resolution) return [];
  if (resolution.changes) {
    return resolution.changes.map((item) => [item.docType === 'INSPECTION_RECORD' ? '检验记录（重新检验后另出）' : DOC_LABELS[item.docType], `第 ${item.line} 行`, item.label, `${item.from} 改成 ${item.to}`]);
  }
  return resolution.items.map((item) => {
    const choices = item.options?.map(({ value, docs }) => `${value}（${docs.join('、')}）`).join('，');
    const lines = item.where?.map(({ docType, line }) => `${DOC_LABELS[docType]}第 ${line} 行`).join('、');
    return [item.docType ? DOC_LABELS[item.docType] : '', item.line ? `第 ${item.line} 行` : lines ?? '', item.field, choices ? `${item.action}：${choices}` : item.action];
  });
}

const approvalRows = ({ approvals }) => approvals.map((item) => [
  ROLE_LABELS[item.role], item.decision === 'APPROVED' ? '同意' : `不同意${item.reason ? `：${item.reason}` : ''}`, beijingTime(item.at),
]);
const sealed = (said) => (said === '同意' ? styled('seal', said) : said);
const editRows = (check) => (check.edits ?? []).map((item) => [DOC_LABELS[item.docType], item.label, item.from ?? '空', item.to ?? '空']);

export function toCsvReport(check) {
  const { columns, rows } = check.matrix;
  const table = [
    ['结论', headline(check)],
    ...facts(check),
    ...cautionRows(check),
    [],
    ['规则', '名称', '结果', '说明', '依据', '怎么改'],
    ...check.rules.map((item) => [item.rule, item.name, STATUS_LABELS[item.status], item.summary, item.evidence.map((e) => `${place(e)}：${e.value ?? '空'}`).join('；'), item.fix]),
    [],
    ['分组', '项目', ...columns.map((type) => DOC_LABELS[type])],
    ...rows.map((row) => [row.group, row.label, ...columns.map((type) => {
      const { text, state } = row.cells[type];
      return state === 'bad' ? `${text}（对不上）` : state === 'missing' ? `${text}（缺）` : text;
    })]),
  ];
  const plan = planRows(check.resolution);
  if (plan.length) table.push([], ['要改的文件', '位置', '项目', '怎么改'], ...plan);
  if (check.repair) table.push([], [`按 ${check.repair.id} 改过的地方`, '位置', '项目', '怎么改'], ...planRows(check.repair));
  const signed = approvalRows(check.repair ?? check);
  if (signed.length) table.push([], ['确认人', '意见', '时间'], ...signed);
  if (check.edits?.length) table.push([], ['人工改过的字段', '项目', '读到的', '改成'], ...editRows(check));
  return BOM + table.map((cells) => toCsvLine(cells.map(safeCell))).join('\r\n');
}

// 要单独上样式的字：红划线的原值、红圈的错值、盖章的意见。
const styled = (className, text) => ({ className, text });
const cellHtml = (cell) => (cell?.className ? `<span class="${cell.className}">${escapeHtml(cell.text)}</span>` : escapeHtml(cell));

function htmlTable(head, rows, className = '') {
  const headCells = head.map((cell) => `<th>${escapeHtml(cell)}</th>`).join('');
  const body = rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cellHtml(cell)}</td>`).join('')}</tr>`).join('\n');
  return `<table class="${className}"><thead><tr>${headCells}</tr></thead><tbody>${body}</tbody></table>`;
}

function matrixTable({ columns, rows }) {
  let group = null;
  const body = rows.map((row) => {
    const heading = row.group === group ? '' : `<tr class="group"><th colspan="${columns.length + 1}">${escapeHtml(row.group)}</th></tr>`;
    group = row.group;
    const cells = columns.map((type) => {
      const { text, state, line } = row.cells[type];
      const shown = state === 'missing' && !text ? '缺' : text;
      return `<td class="${state}">${state === 'bad' ? cellHtml(styled('ring', shown)) : escapeHtml(shown)}${line && state === 'bad' ? `<small>第 ${line} 行</small>` : ''}</td>`;
    });
    return `${heading}<tr><th>${escapeHtml(row.label)}</th>${cells.join('')}</tr>`;
  });
  return `<table class="matrix"><thead><tr><th></th>${columns.map((type) => `<th>${DOC_LABELS[type]}${DOC_ABBR[type] ? `<small>${DOC_ABBR[type]}</small>` : ''}</th>`).join('')}</tr></thead><tbody>${body.join('\n')}</tbody></table>`;
}

function sourceSection(check, sources) {
  const marked = new Map();
  for (const row of check.matrix.rows) {
    for (const [type, { line, state }] of Object.entries(row.cells)) {
      if (line && state === 'bad') marked.set(type, (marked.get(type) ?? new Set()).add(line));
    }
  }
  return DOC_TYPES.filter((type) => sources[type]).map((type) => {
    const { name, lines } = sources[type];
    const body = lines.map((line, i) => `<li${marked.get(type)?.has(i + 1) ? ' class="bad"' : ''}>${escapeHtml(line) || '&nbsp;'}</li>`).join('');
    return `<h3>${DOC_LABELS[type]} <span>${escapeHtml(name)}</span></h3><ol>${body}</ol>`;
  }).join('\n');
}

// 和首屏那张通知单一样：白底黑字，深蓝的标题和表格线，红的编号、划线和章。
const STYLE = `
@font-face { font-family: Barlow; font-weight: 500; src: url("/fonts/barlow-latin-500-normal.woff2") format("woff2"); }
@font-face { font-family: Barlow; font-weight: 600; src: url("/fonts/barlow-latin-600-normal.woff2") format("woff2"); }
@font-face { font-family: DeskHei; font-weight: 900; src: url("/fonts/noto-sans-sc-900-desk.woff2") format("woff2"); }
@page { size: A4 landscape; margin: 14mm; }
:root { --text: #16181c; --soft: #5b6167; --blue: #1f3a6e; --line: #8f9cb6; --tint: #e4e7ed; --red: #c21a1f; --green: #1a6641; --lack: #f3eccb; --hei: Barlow, DeskHei, "PingFang SC", "Microsoft YaHei", sans-serif; }
body { font: 500 14px/1.6 Barlow, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif; color: var(--text); background: #fff; max-width: 1100px; margin: 32px auto; padding: 0 20px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
h1 { width: fit-content; margin: 0 0 14px; padding: 0 6px 5px; border-bottom: 5px double var(--blue); color: var(--blue); font: 900 28px/1.25 var(--hei); letter-spacing: .06em; }
h2 { margin: 28px 0 8px; color: var(--blue); font: 900 17px/1.4 var(--hei); break-after: avoid; } h3 { margin: 16px 0 4px; font-size: 14px; break-after: avoid; } h3 span { font-weight: 500; color: var(--soft); }
p { margin: 0 0 8px; } .gate { width: fit-content; margin: 0 0 10px; padding: 3px 12px 4px; border: 2.5px solid; border-radius: 5px; font: 900 18px/1.4 var(--hei); } .gate.BLOCK { color: var(--red); } .gate.CLEAR { color: var(--green); }
dl { display: flex; flex-wrap: wrap; margin: 14px 0; border: solid var(--blue); border-width: 2px 1px 1px 2px; } dl div { display: flex; flex: 1 1 30%; border: solid var(--blue); border-width: 0 1px 1px 0; } dl .wide { flex-basis: 100%; }
dt { flex: none; width: 5.2em; padding: 6px 10px; border-right: 1px solid var(--line); background: var(--tint); color: var(--blue); } dd { margin: 0; padding: 6px 10px; }
table { width: 100%; border-collapse: collapse; border: 2px solid var(--blue); } th, td { border: 1px solid var(--line); padding: 5px 8px; text-align: left; vertical-align: top; font-weight: 500; }
thead th, .group th { background: var(--tint); color: var(--blue); } thead { display: table-header-group; } tr, li { break-inside: avoid; } .group { break-after: avoid; } td small, th small { display: block; }
.matrix td { text-align: center; } td.missing { background: var(--lack); } .ring { display: inline-block; padding: 0 9px; border: 2px solid var(--red); border-radius: 50% 46% 52% 48% / 54% 50% 50% 46%; font-weight: 600; } .state { color: var(--red); font-weight: 600; } .rules td:nth-child(-n + 3), .signing td:first-child { white-space: nowrap; }
.from { color: var(--soft); text-decoration: line-through var(--red) 2px; } .to { font-size: 16px; font-weight: 700; line-height: 1.35; }
.seal { display: inline-block; white-space: nowrap; padding: 4px 9px 5px 11px; border: 2.5px solid; border-radius: 4px; color: var(--red); font: 900 19px/1.1 var(--hei); letter-spacing: .1em; rotate: -4deg; } tr:nth-child(even) .seal { rotate: 3deg; }
ol { margin: 0; padding-left: 36px; } li::marker { color: var(--soft); } li.bad { font-weight: 600; text-decoration: underline var(--red) 2px; text-underline-offset: 4px; } li.bad::marker { color: var(--red); }
.notice { max-width: 720px; } .notice h1 { margin-inline: auto; } .notice h1 + p { margin-bottom: 0; } .notice dl div:not(.wide) { flex-basis: 46%; } .notice dl div:first-child dd { color: var(--red); font-size: 19px; font-weight: 600; line-height: 1.2; } .notice table { margin-top: 14px; } .notice :is(td, th) { padding: 7px 10px; }
.signing td { height: 48px; vertical-align: middle; } .signing th:last-child { width: 34%; }
@media screen and (max-width: 900px) { table { display: block; overflow-x: auto; } th, td { min-width: 64px; } .matrix td { min-width: 78px; } .rules td:nth-child(n + 4) { min-width: 220px; } }
@media screen and (max-width: 600px) {
  h1 { font-size: 23px; letter-spacing: .02em; } dl div, .notice dl div:not(.wide) { flex-basis: 100%; } .signing :is(th, td) { min-width: 0; } .signing td:first-child { white-space: normal; } .signing th:last-child { width: 24%; }
  .changes, .changes tbody { display: block; } .changes thead, .changes td:nth-child(2) { display: none; }
  .changes tr { display: grid; grid-template-columns: auto auto auto 1fr; gap: 2px 14px; padding: 10px 12px; } .changes tr + tr { border-top: 1px solid var(--line); }
  .notice .changes td { min-width: 0; padding: 0; border: 0; } .changes td:nth-child(1) { font-weight: 600; } .changes td:nth-child(4) { grid-column: 3 / -1; }
  .changes td:nth-child(5), .changes td:nth-child(6) { grid-column: 1 / -1; }
  .changes td:nth-child(5)::before { content: "原来　"; color: var(--blue); } .changes td:nth-child(6)::before { content: "改成　"; color: var(--blue); }
}
@media print { body { max-width: none; margin: 0; padding: 0; } }
`;

const page = (title, body, style = '') => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><style>${STYLE}${style}</style></head>
${body}</html>`;

// 长的一项单独占一行。
const factList = (entries) => `<dl>${entries.map(([name, value]) => `<div${String(value).length > 24 ? ' class="wide"' : ''}><dt>${name}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}</dl>`;

// 给改文件的人用的一页纸：改哪份、哪一行、原来是什么、改成什么、谁同意的。
export function toNotice(check) {
  const plan = check.repair ?? check.resolution;
  const revised = new Map(plan.changes.filter((item) => item.path === 'revision').map((item) => [item.docType, item]));
  const edited = (plan.edits ?? []).map((item) => ({ ...item, label: `${item.label}（核对前改的）` }));
  const rows = [...edited, ...plan.changes].map((item) => [DOC_LABELS[item.docType], item.doc ?? '', item.line ? `第 ${item.line} 行` : '', item.label,
    item.from === null || item.from === '' ? '空' : styled('from', item.from), styled('to', item.to === '' ? '空' : item.to)]);
  const versions = [...revised].map(([type, item]) => (type === 'INSPECTION_RECORD'
    ? `重新检验后出检验记录 ${item.to} 版，原 ${item.from ?? ''} 版留存` : `${DOC_LABELS[type]} ${item.from ?? '空'} 版换成 ${item.to} 版`)).join('；');
  const failed = check.rules.filter((item) => item.status !== 'PASS');
  const recheck = check.repair ? (awaitsRecord(check) ? `${RECHECK}，新记录出来以后再核对` : failed.length ? `还有 ${failed.map((item) => item.rule).join('、')} 没过` : GATE_LABELS.CLEAR) : '还没复核';
  const effective = [...plan.changes].filter((item) => item.path === 'revision_date').map((item) => item.to).sort().at(-1) ?? '';
  const facts = [['通知单编号', plan.id.replace('RES', 'XG')], ['生效日期', effective], ['变更', `${check.change.id ?? '未编号'} 第 ${check.change.revision ?? '?'} 版`], ['方案', plan.id], ['换版', versions], ['复核', recheck],
    ...(plan.hold ? [['隔离复检', `${plan.hold.from} 至 ${plan.hold.to} 按旧版做的零件，按新规格复检`]] : []), ...cautionRows(check), ['时间', beijingTime(check.createdAt)]];
  const body = `<body class="notice"><h1>质量文件修改通知单</h1><p>${escapeHtml(check.title)}</p>${factList(facts)}
${htmlTable(['文件', '文件编号', '位置', '项目', '原来', '改成'], rows, 'changes')}
${htmlTable(['角色', '意见', '时间', '签字'], approvalRows(check.repair ?? check).map(([role, said, at]) => [role, sealed(said), at, '']), 'signing')}</body>`;
  return page(`修改通知单 ${check.change.id ?? ''}`, body, '@page { size: A4 portrait; }');
}

export function toHtmlReport(check, sources) {
  const plan = planRows(check.resolution);
  const signed = approvalRows(check.repair ?? check);
  const sections = [
    `<h2>6 份文件对照</h2>${matrixTable(check.matrix)}`,
    `<h2>7 条规则</h2>${htmlTable(['规则', '名称', '结果', '说明', '怎么改'], check.rules.map((item) => [item.rule, item.name, item.status === 'PASS' ? STATUS_LABELS.PASS : styled('state', STATUS_LABELS[item.status]), item.summary, item.fix]), 'rules')}`,
    plan.length ? `<h2>${check.resolution.id ? `修改方案 ${escapeHtml(check.resolution.id)}` : '要改的地方'}</h2>${htmlTable(['文件', '位置', '项目', '怎么改'], plan)}` : '',
    check.repair ? `<h2>按 ${escapeHtml(check.repair.id)} 改过的地方</h2>${htmlTable(['文件', '位置', '项目', '怎么改'], planRows(check.repair))}` : '',
    signed.length ? `<h2>负责人确认</h2>${htmlTable(['角色', '意见', '时间'], signed.map(([role, said, at]) => [role, sealed(said), at]))}` : '',
    check.edits?.length ? `<h2>人工改过的字段</h2>${htmlTable(['文件', '项目', '读到的', '改成'], editRows(check))}` : '',
    `<h2>原文</h2>${sourceSection(check, sources)}`,
  ];
  const body = `<body><h1>质量文件核对报告</h1><p class="gate ${check.gate}">${escapeHtml(headline(check))}</p><p>${escapeHtml(check.title)}</p>
${factList([...facts(check), ...cautionRows(check)])}
${sections.filter(Boolean).join('\n')}</body>`;
  return page(`核对报告 ${check.change.id ?? check.caseId}`, body);
}
