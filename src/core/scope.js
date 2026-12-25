import { recordAt } from './csv.js';
import { cleanText, identity, lineOf, toLocator } from './normalize.js';
import { affectedPairs } from './rules.js';
import { readSpecText } from './tolerance.js';

const unique = (list) => [...new Map(list.map((item) => [identity(item), item])).values()];

// 自由格式的变更单常常不单列受影响特性，只在变更内容里写到。别的文件里有这个特性、变更内容里又一字不差写着的，就算它；
// 工序取变更单列了、那份文件里这个特性也写着的。补出来的名字记在 scope_from，回复里照实说。
export function fillScope(event, documents) {
  if (event.absent || affectedPairs(event).length) return;
  const rows = documents.flatMap((doc) => doc.fields.characteristics ?? []).filter((row) => cleanText(row.characteristic_id) && cleanText(row.process_step_id));
  const summary = cleanText(event.change_summary);
  const written = unique(rows.map((row) => row.characteristic_id)).filter((name) => name.length > 1 && summary.includes(cleanText(name)));
  const listed = event.affected_characteristics.length > 0;
  const names = listed ? event.affected_characteristics : written.filter((name) => !written.some((other) => other !== name && other.includes(name)));
  const steps = event.affected_process_steps.map(identity);
  const links = names.flatMap((name) => unique(rows.filter((row) => identity(row.characteristic_id) === identity(name) && steps.includes(identity(row.process_step_id))).map((row) => row.process_step_id))
    .map((step) => ({ process_step_id: step, characteristic_id: name, locator: event.loc?.change_summary ?? event.affected_links[0]?.locator ?? null })));
  if (!links.length) return;
  // 豆包只写出要求值、没写是哪个特性的，值写全了就留给这一个特性；没写全的，由变更内容里的话来定。
  const { specification } = event.affected_links[0] ?? {};
  if (links.length === 1 && specification && ['target', 'minimum', 'maximum'].every((key) => specification[key] !== null)) links[0].specification = specification;
  if (!listed) Object.assign(event, { affected_characteristics: names, scope_from: names });
  event.affected_links = links;
}

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 工序号整个出现才算；只有数字的，前面还要写着工位、工序。
const mentions = (line, step) => new RegExp(`${/^\d+$/.test(step) ? '(?:工位|工序|岗位)\\s*' : '(?<![\\w.-])'}${escaped(step)}(?![\\w.-])`, 'i').test(line);

// 豆包漏了单位的，回这一行找：数字后面紧跟着的，是这组文件里用过的哪个单位。
const unitIn = (line, spec, units) => units.find((unit) => ['target', 'minimum', 'maximum'].some((key) => spec[key] !== null
  && new RegExp(`(?<![\\d.])${escaped(String(spec[key]))}\\s*${escaped(unit)}(?![\\w/²])`).test(line))) ?? null;

// 豆包漏抄了目标值或上下限的，把这一行的规格重读一遍来补。先去掉数字后面的单位，再按格子、分句、从每个数开头各读一次：
// 和已经抄到的数都一致的才用；几处读出来不一样，补哪个都没把握，就空着。
const LIMITS = ['target', 'minimum', 'maximum'];
function limitsIn(line, units) {
  const plain = units.reduce((rest, unit) => rest.replace(new RegExp(`(?<=\\d)\\s*${escaped(unit)}(?![\\w/²])`, 'g'), ''), line)
    .replace(/(?:不到|不满|不足)(?=\s*\d)/g, '不低于').replace(/(?:冲过|超过|超出)(?=\s*\d)/g, '不高于');
  const pieces = plain.split(/[\t；;。]/).concat(plain);
  return [...new Set(pieces.flatMap((text) => [text, ...[...text.matchAll(/(?<![\w.±+/~～-]|\d\s*到\s*)\d/g)].map(({ index }) => text.slice(index))]))].map(readSpecText);
}
function fillLimits({ characteristic_id: name, specification: spec }, lines, line, units, alone) {
  const lacking = LIMITS.filter((key) => spec[key] === null);
  const text = lines[line - 1];
  // 行号对不上这个特性的，不从那一行补。
  if (!lacking.length || !text || (!text.includes(name) && lines.some((other) => other.includes(name)))) return;
  if (lacking.length === LIMITS.length && !alone) return;
  const read = recordAt(lines, line).cells.flatMap((cell) => limitsIn(cell, units))
    .filter((limits) => (lacking.length < LIMITS.length || (limits.minimum !== null && limits.maximum !== null)) && LIMITS.every((key) => spec[key] === null || spec[key] === limits[key]));
  for (const key of lacking) {
    const [value, ...others] = new Set(read.map((limits) => limits[key]).filter((found) => found !== null));
    if (value === undefined || others.length) continue;
    spec[key] = value;
    // “60±3”算出来的上下限，原文里没有这个数，留着这一行备查。
    if (/[±+]/.test(text)) spec.written ??= text;
    delete spec.unread?.[key];
  }
}

// 自由格式的作业指导书、检验记录常把工序写在标题或地点里，豆包会漏掉。别的文件列过的工序，这份原文里只出现了一个的，就是它。
export function fillSteps(parts, sources, types) {
  const specs = [...parts.CHANGE?.event.affected_links ?? [], ...Object.values(parts).flatMap(({ document }) => document?.fields.characteristics ?? [])];
  const units = [...new Set(specs.map((row) => row.specification?.unit).filter(Boolean))].sort((x, y) => y.length - x.length);
  const known = [...new Set([...parts.CHANGE?.event.affected_process_steps ?? [], ...Object.values(parts).flatMap(({ document }) => document?.fields.process_steps ?? [])])];
  const filled = types.filter((type) => parts[type]?.document).map((type) => {
    const document = structuredClone(parts[type].document);
    const { fields } = document;
    const lines = sources[type]?.lines ?? [];
    if (!fields.process_steps.length) {
      const found = known.filter((step) => lines.some((line) => mentions(line, step)));
      if (found.length === 1) {
        fields.process_steps = found;
        document.loc = { ...document.loc, process_steps: toLocator(lines.findIndex((line) => mentions(line, found[0])) + 1) };
      }
    }
    if (fields.process_steps.length === 1) for (const row of fields.characteristics ?? fields.risks ?? []) row.process_step_id ??= fields.process_steps[0];
    const rows = fields.characteristics ?? [];
    for (const row of rows) {
      const { specification: spec, locator } = row;
      const line = lineOf(locator);
      fillLimits(row, lines, line, units, rows.filter((other) => other.locator === locator).length === 1);
      if (spec.unit === null) spec.unit = unitIn(lines[line - 1] ?? '', spec, units);
    }
    return [type, { document }];
  });
  return { ...parts, ...Object.fromEntries(filled) };
}
