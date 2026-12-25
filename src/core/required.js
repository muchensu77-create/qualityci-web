import { SPEC_FIELDS } from './constants.js';
import { unitName } from './names.js';
import { cleanText, unitKey } from './normalize.js';
import { readSpecText } from './tolerance.js';

const N = '\\d+(?:\\.\\d+)?';
// 九十、一百零五这样的数只认出来，不换算，由用户填。
const SPOKEN = '(?<!分之)(?=[一二两三四五六七八九零〇]*[十百])[一二两三四五六七八九十百零〇]{2,}';
// 写在数前面的符号，自带单位。
const MARK = '[φΦØø⌀∅]|HR[ABC]|HBW?|HV|R[az]|[DA]C';
// 孔轴的配合代号，比如 12H7 里的 H7。
const FIT = '[A-Za-z]{1,2}\\d{1,2}(?![\\d.])';
// 90、φ90、±5、90±5、85~95、85-95、10.2 +0.1/-0、10.2(+0.1/0)
const VALUE = `${SPOKEN}|±\\s*${N}|(?:(?:${MARK})\\s*)?${N}(?:\\s*[±~-]\\s*${N}|\\s*\\(?\\+\\s*${N}\\s*/\\s*-?\\s*${N}\\)?)?(?:${FIT})?`;
const UNIT = '[A-Za-z%°μΩ]+[23]?(?:[.·⋅*/][A-Za-z]+[23]?)*|个?(?:牛顿米|牛米|千牛|毫米|微米|厘米|兆帕)|摄氏度|小时|分钟|分(?!别)|万?[秒度级颗粒个处点道条根件把只支项种款万人名家台辆套线班次遍圈号版步张页行列年月日天组批箱片层]';
const QUANTITY = new RegExp(`(${VALUE})\\s*(?:\\(\\s*(${UNIT})\\s*\\)|(${UNIT}))?`, 'g');
// 编号、日期和 1-2-3 这样的顺序不是量值。
const CODE = new RegExp(`(?<![\\d.A-Za-z])(?!(?:${MARK})\\d)[A-Z][A-Za-z-]*\\d[\\w.-]*|\\d+(?:[-/:]\\d+){2,}`, 'g');
// 认识的计量单位。不认识的后缀当成没写单位，免得把有关的数当无关放过。
const KNOWN_UNIT = /^(?:[kMGmnμ]?(?:N|Pa|V|A|W|g|s|L|l|Hz|J|Ω|F)|[kcmdnμ]?m|N[·⋅.*]?m|bar|psi|°C?|deg|%|h|min|rpm|lx|lm|dB|HR[ABC]|HBW?|HV|pcs|ppm|cc)[23]?(?:\/[A-Za-z]+[23]?)*$/;
const SAME_UNITS = {
  牛顿米: ['N·m'], 牛米: ['N·m'], 千牛: ['kN'], 毫米: ['mm'], 微米: ['μm'], 厘米: ['cm'], 兆帕: ['MPa'],
  摄氏度: ['°C'], 度: ['°C', 'deg', '°'], 小时: ['h'], 分钟: ['min'], 秒: ['s'], 颗: ['颗', '粒'], 粒: ['颗', '粒'], 个: ['颗', '粒'],
};

const WAYS = '提高|提升|提|增加|增大|增|加大|加严|加|上调|调高|升|降低|下调|调低|降|减小|减少|减|延长|缩短|调整|调|更改|变更|修改|改|变|收紧|收严|放宽|放|缩小|缩|扩大|更新|统一|设|定';
const AT_MOST = '不(?:允许|得|应|可|能)?(?:超过|大于|高于|多于)|最多|≤|<=';
const AT_LEAST = '不(?:允许|得|应|可|能)?(?:低于|小于|少于)|至少|≥|>=';
const TO = new RegExp(`(?:[^\\s\\d,、](?:到|至|为|成)|改|→|->|=>|新(?!增)[^\\d,]{0,6}|现(?!场)[^\\d,]{0,4}|[改更调变]后[^\\d,]{0,6}|应为|要求|执行|${AT_MOST}|${AT_LEAST})[\\s:(]*$`);
const FROM = /(?:由|从|自|原(?!因|材)|旧|[改更调变]前|目前)[^\d,]{0,8}$/;
const WAS = /(?:原(?!因|材)|旧|[改更调变]前)[^\d,]{0,8}$/;
const DROPPED = /^\s*(?:作废|废止|取消|停用|不再)/;
const INTO = /^\s*(?:变|换|到|至)\s*$/;
const STATED = /(?:目标值?|标准值|名义值?|上限|下限|最大值?|最小值?)[\s:=是]*$/;
// “118 到 132 算合格”写的就是上下限。
const PASSES = /^[^\d,;。]{0,8}?(?:合格|之间|范围内|以内)/;
const KEPT = /不变|保持|维持|沿用/;
const BY = new RegExp(`(?:${WAYS})了?\\s*$`);
const LABELS = [['maximum', new RegExp(`上限|最大|${AT_MOST}`, 'g')], ['minimum', new RegExp(`(?<!上)下限|最小|${AT_LEAST}`, 'g')], ['target', /目标|标准值|名义/g]];
// 紧挨在数前面的是这些词，说的就不是规格。
const OTHER_SUBJECT = new RegExp(`(?:版本|版次|编号|[图料件批]号|供应商|人员|人|设备|产线|车型|价格|成本|周期|寿命|节拍|日期|等级|率|RPN|严重度|频度|探测度|过程能力|[CP]pk?)(?:数量|数)?(?:\\s|:|要求|由|从|自|原来的|原|(?:${WAYS})(?:到|至|为|成)?)*$`);
const LIMITS = ['target', 'minimum', 'maximum'];

// 件、人、台这些量词，说的不是规格。
const isCount = (unit) => /^[\u4e00-\u9fff]+$/.test(unit ?? '') && !(unit in SAME_UNITS);
// 没写数，意思是一个都不能有。
const NONE_ALLOWED = /不得(?:检出|有|出现|存在)|不允许(?:有|出现|存在|检出)|不再允许|不许有|禁止(?:有|出现|存在)|零容忍|取消[^,;。]{0,6}允许/;
const TALLIED = ['颗', '粒', '个', '处', '点', '条'];
const tidy = (value) => Number(value.toFixed(6));
const sameUnit = (written, unit) => (SAME_UNITS[written] ?? [written])
  .some((name) => unitKey(unitName(name)).toLowerCase() === unitKey(unitName(unit)).toLowerCase());

function labelBefore(text) {
  const found = LABELS.map(([key, pattern]) => [key, [...text.matchAll(pattern)].at(-1)?.index ?? -1]);
  const [key, at] = found.reduce((best, item) => (item[1] > best[1] ? item : best));
  return at < 0 ? null : key;
}

function unitOfMark(written) {
  const [mark] = new RegExp(`^(?:${MARK})`).exec(written) ?? [];
  if (!mark) return null;
  return { H: mark, R: 'μm', D: 'V', A: 'V' }[mark[0]] ?? 'mm';
}

function readValue(raw) {
  const written = raw.replace(new RegExp(`(?<=\\d)(?:${FIT})$`), '');
  const numbers = (written.match(new RegExp(N, 'g')) ?? []).map(Number);
  if (written.startsWith('±')) return { value: null, limits: null, tolerance: numbers[0] };
  if (numbers.length < 2) return { value: numbers[0] ?? null, limits: null, tolerance: null };
  return { value: null, limits: readSpecText(written.replace(/[()]/g, '').replace(/-(?=\s*\d+(?:\.\d+)?$)(?<!\/\s*-)/, '~')), tolerance: null };
}

// 把变更内容里的数一个个找出来，看前面的话判断它是旧值、新值，还是只说了变多少。
function readQuantities(summary) {
  const text = cleanText(summary).replace(new RegExp(`(上下限\\D*${N})\\s*[和、,/]\\s*(?=\\d)`, 'g'), '$1~')
    .replace(new RegExp(`(${N})\\s*(${UNIT})?\\s*[到至]\\s*(${N})(?=[^\\d,;。]{0,8}?(?:合格|之间|范围内|以内))`, 'g'), (all, low, unit, high) => (Number(low) < Number(high) ? `${low}~${high}` : all));
  const masked = text.replace(CODE, (code) => '#'.repeat(code.length));
  const quantities = [];
  let labelFrom = 0;
  for (const match of masked.matchAll(QUANTITY)) {
    const previous = quantities.at(-1);
    const start = match.index;
    const sentence = Math.max(masked.lastIndexOf(';', start), masked.lastIndexOf('。', start)) + 1;
    const segment = Math.max(sentence, masked.lastIndexOf(',', start) + 1);
    const gap = masked.slice(Math.max(sentence, previous?.end ?? 0), start);
    const follows = INTO.test(gap) && (/[变换]/.test(gap) ? Boolean(previous) : ['from', 'by'].includes(previous?.role));
    const [role = null] = [['to', follows || TO.test(gap)], ['from', FROM.test(gap) || DROPPED.test(masked.slice(start + match[0].trimEnd().length))], ['stated', STATED.test(gap) || (/[~-]/.test(match[1]) && PASSES.test(masked.slice(start + match[0].trimEnd().length)))], ['by', BY.test(gap)]].find(([, fits]) => fits) ?? [];
    const unit = (match[2] ?? match[3])?.replace(/^个(?=.)/, '') ?? unitOfMark(match[1]);
    const verb = role === 'by' ? BY.exec(gap)[0].length : 0;
    quantities.push({
      ...readValue(match[1]), role, was: WAS.test(gap), sentence, segment, start: start - verb, end: start + match[0].trimEnd().length, text,
      unit: unit && (KNOWN_UNIT.test(unit) || /[\u4e00-\u9fff]/.test(unit)) ? unit : null,
      key: labelBefore(masked.slice(Math.max(sentence, labelFrom), start)),
      other: OTHER_SUBJECT.test(masked.slice(segment, start)), kept: KEPT.test(masked.slice(segment).split(/[,;。]/, 1)[0]),
    });
    if (role === 'to' || role === 'stated') labelFrom = quantities.at(-1).end;
  }
  return quantities;
}

// 两个数能不能是同一项的新旧值：单位不打架，也不是一个写上限一个写下限。
function fits(a, b) {
  if (a.key && b.key && a.key !== b.key) return false;
  if (a.unit && b.unit) return a.unit === b.unit || sameUnit(a.unit, b.unit);
  return !isCount(a.unit) && !isCount(b.unit);
}

// 新值和旧值配成一处改动；直接写“上限 105”的就是要求的值；没配上的数单独留着。
function readMoves(summary) {
  const moves = [];
  let rest = [];
  const add = (from, to) => {
    const [first, last] = from && from.start > to.start ? [to, from] : [from ?? to, to];
    moves.push({ ...to, from, unit: to.unit ?? from?.unit ?? null, key: to.key ?? from?.key ?? null, other: first.other, quote: to.text.slice(first.start, last.end) });
  };
  for (const quantity of readQuantities(summary)) {
    if (quantity.role === 'to') {
      const from = rest.findLast((item) => fits(item, quantity) && (item.role === 'from' || (item.role !== 'by' && item.segment === quantity.segment))) ?? null;
      rest = rest.filter((item) => item !== from && !(item.role === 'by' && item.segment === quantity.segment));
      add(from, quantity);
      continue;
    }
    // “8±1（原 6±1）”先写新值再写旧值。
    const known = (item) => item.sentence === quantity.sentence && fits(item, quantity);
    const to = quantity.was ? rest.findLast((item) => [null, 'stated'].includes(item.role) && known(item)) : null;
    const move = quantity.was && !to ? moves.findLast((item) => !item.from && known(item)) : null;
    if (to) {
      rest = rest.filter((item) => item !== to);
      add(quantity, to);
    } else if (move) {
      moves.splice(moves.indexOf(move), 1);
      add(quantity, move);
    } else rest.push(quantity);
  }
  const left = rest.map((item) => ({ ...item, from: null, quote: item.text.slice(item.start, item.end) }));
  return { moves: [...left.filter((item) => item.role === 'stated'), ...moves], rest: left.filter((item) => item.role !== 'stated') };
}

function holds(specs, quantity, keys = LIMITS) {
  if (!quantity) return false;
  const { value, limits, tolerance } = quantity;
  return specs.some((spec) => {
    if (tolerance !== null) return tidy(spec.maximum - spec.target) === tolerance || tidy(spec.target - spec.minimum) === tolerance;
    return limits ? LIMITS.every((key) => limits[key] === null || limits[key] === spec[key]) : keys.some((key) => spec[key] === value);
  });
}

// 认这处改动说的是哪个特性：单位要对得上，旧值或新值要在文件里，只剩一个才算认准。
function ownerOf(move, pairs, specsOf) {
  if (!move.unit && move.other) return { related: false };
  const candidates = move.unit ? pairs.filter((pair) => specsOf(pair).some((spec) => sameUnit(move.unit, spec.unit))) : pairs;
  const holding = [move.from, move].map((quantity) => candidates.filter((pair) => holds(specsOf(pair), quantity))).find((list) => list.length) ?? [];
  const named = move.key && candidates.length === 1 ? candidates[0] : null;
  return { related: candidates.length > 0, pair: (holding.length === 1 ? holding[0] : null) ?? (holding.length ? null : named) };
}

function valuesOf(move, specs) {
  if (move.limits) return Object.fromEntries(LIMITS.filter((key) => move.limits[key] !== null).map((key) => [key, move.limits[key]]));
  if (move.tolerance !== null) return { minimum: tidy(specs[0].target - move.tolerance), maximum: tidy(specs[0].target + move.tolerance) };
  const keyOf = (value) => LIMITS.find((key) => specs.some((spec) => spec[key] === value));
  return { [move.key ?? keyOf(move.from?.value) ?? keyOf(move.value) ?? 'target']: move.value };
}

const filled = (specification) => SPEC_FIELDS.some(({ key }) => key !== 'unit' && typeof specification?.[key] === 'number');
const stated = (event) => (event.affected_links ?? []).some((link) => filled(link.specification));

// 组合表或页面上写明的要求值。
function statedRequirement(event, pair) {
  const index = event.affected_links.findIndex((link) => filled(link.specification)
    && link.process_step_id === pair.process_step_id && link.characteristic_id === pair.characteristic_id);
  if (index < 0) return null;
  const { specification, locator } = event.affected_links[index];
  const values = Object.fromEntries(SPEC_FIELDS.map(({ key }) => [key, specification[key]]).filter(([, value]) => value !== null && value !== undefined));
  return { values, locator, path: `event.affected_links.${index}.specification` };
}

// 没配成新旧值、但看着和规格有关的数。
function looseEnds(rest, pairs, specsOf) {
  const isHeld = (item, keys) => pairs.some((pair) => holds(specsOf(pair), item, keys));
  // “A：90；B：100，切换到 B”没写单位，其中一个数又正好是文件里的，剩下那个就得问。
  const bare = rest.filter((item) => item.role === null && !item.unit && !item.other && item.value !== null);
  const asked = new Set(bare.some((item) => isHeld(item)) ? bare.filter((item) => !isHeld(item)) : []);
  return rest.filter((item) => {
    if (asked.has(item)) return true;
    if (item.role === 'by' && (!item.unit || item.unit === '%')) return !item.other && !/^\s*[个项种]/.test(item.text.slice(item.end, item.end + 4));
    if (item.unit === '个' || !ownerOf(item, pairs, specsOf).related) return false;
    const held = isHeld(item, item.key ? [item.key] : LIMITS);
    if (item.role === 'from') return !item.kept && Boolean(item.unit || held);
    return Boolean(item.unit || item.tolerance !== null) && (item.role === 'by' || !held);
  });
}

// 变更单要求各个特性改成的值，以及写了数却认不准是哪一项的。写明的优先，没写再从变更内容里认；整份只读一遍。
export function readRequirements(event, pairs, findSpecs) {
  if (!pairs.length) return { byPair: new Map(), unclear: [] };
  if (stated(event)) return { byPair: new Map(pairs.map((pair) => [pair.key, statedRequirement(event, pair)])), unclear: [] };
  const specs = new Map(pairs.map((pair) => [pair.key, findSpecs(pair)]));
  const specsOf = (pair) => specs.get(pair.key);
  const { moves, rest } = readMoves(event.change_summary);
  const byPair = new Map();
  const open = [];
  for (const move of moves) {
    const { related, pair } = ownerOf(move, pairs, specsOf);
    if (pair) {
      const values = { ...byPair.get(pair.key)?.values, ...valuesOf(move, specsOf(pair)) };
      byPair.set(pair.key, { values, locator: event.loc?.change_summary, path: null });
    } else if (related) open.push(move);
  }
  if (event.no_requirement) return { byPair, unclear: [] };
  const unclear = [...open, ...looseEnds(rest, pairs, specsOf)].flatMap(toQuestions);
  const [none] = NONE_ALLOWED.exec(cleanText(event.change_summary)) ?? [];
  const allowed = pairs.some((pair) => !byPair.has(pair.key) && specsOf(pair).some((spec) => TALLIED.includes(unitName(spec.unit)) && spec.maximum > 0));
  return { byPair, unclear: none && allowed && !unclear.length ? [{ text: none, key: 'maximum', to: 0 }] : unclear };
}

// 一处改动可能同时给了上下限，拆成一项一问。
function toQuestions({ quote, limits, key, value, role }) {
  if (!limits) return [{ text: quote, key, to: ['by', 'from'].includes(role) ? null : value }];
  return LIMITS.filter((name) => limits[name] !== null).map((name) => ({ text: quote, key: name, to: limits[name] }));
}
