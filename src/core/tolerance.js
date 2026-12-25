import { cleanText } from './normalize.js';

const NUMBER = '\\d+(?:\\.\\d+)?';
const UNIT = '([A-Za-z%°℃μΩ²³/·]*)';
const MAX_TEXT = 200;
const BETWEEN = '[^\\d±+-]{0,30}?';
const NOT_UNIT = /^(?:nominal|target|tolerance|spec|with)$/i;
const PATTERNS = [
  // 两个偏差都写明正负：-0.02/-0.05、(+0.05, +0.02)、+0.2 -0.1。
  [new RegExp(`(${NUMBER})\\s*${UNIT}\\s*\\(?\\s*([+-])\\s*(${NUMBER})(?:\\s*[/,]\\s*|\\s+)([+-])\\s*(${NUMBER})\\s*\\)?\\s*${UNIT}`), (m) => {
    const offsets = [Number(m[3] + m[4]), Number(m[5] + m[6])].sort((a, b) => a - b);
    return m[7] === '%' && m[2] !== '%' ? null : range(m[1], offsets[0], offsets[1], m[7] || m[2]);
  }],
  // “上偏差 0.3，下偏差 0.2”没写下偏差是正是负，下限留空让人填。
  [new RegExp(`(${NUMBER})\\s*${UNIT}${BETWEEN}上(?:偏差|差)[\\s:为]*\\+?\\s*(${NUMBER})[^\\d+-]*下(?:偏差|差)`), (m) => ({ target: Number(m[1]), maximum: tidy(Number(m[1]) + Number(m[3])), unit: m[2] })],
  [new RegExp(`(${NUMBER})\\s*${UNIT}${BETWEEN}\\+\\s*(${NUMBER})\\s*(?:[/,]\\s*-?|-)\\s*(${NUMBER})\\s*${UNIT}`), (m) => range(m[1], -m[4], +m[3], m[5] || m[2])],
  [new RegExp(`(${NUMBER})\\s*${UNIT}${BETWEEN}±\\s*(${NUMBER})\\s*${UNIT}`), (m) => (m[4] === '%' && m[2] !== '%' ? null : range(m[1], -m[3], +m[3], m[4] || m[2]))],
  [new RegExp(`(${NUMBER})\\s*${UNIT}\\s*\\(\\s*(${NUMBER})\\s*[~～至-]\\s*(${NUMBER})\\s*${UNIT}\\s*\\)`), (m) => ({ target: Number(m[1]), minimum: Number(m[3]), maximum: Number(m[4]), unit: m[2] || m[5] })],
];

// 目标和上下限分开写的：“标准 5 mm，不得小于 4 mm，也不得超过 6 mm”。
const PIECES = {
  target: '目标值?|标准值?|名义值?|\\btarget|\\bnominal',
  minimum: '≥|>=|不(?:允许|得|应|可|能)?(?:低于|小于|少于)|至少|下限值?|最小值?|最低值?|\\bmin(?:imum)?\\.?|\\blsl',
  maximum: '≤|<=|不(?:允许|得|应|可|能)?(?:高于|大于|多于|超过)|最多|not\\s+to\\s+exceed|上限值?|最大值?|最高值?|\\bmax(?:imum)?\\.?|\\busl',
};

function readPieces(text) {
  const found = Object.entries(PIECES).map(([key, words]) => [key, new RegExp(`(?:${words})[\\s:为是在]*(${NUMBER})\\s*${UNIT}`, 'i').exec(text)]).filter(([, match]) => match);
  const spec = Object.fromEntries(found.map(([key, match]) => [key, Number(match[1])]));
  const unit = found.map(([, match]) => match[2]).find(Boolean);
  const ends = new RegExp(`^\\D{0,12}?(${NUMBER})\\s*${UNIT}\\s*(以下|以内|以上|min\\.?|max\\.?)$`, 'i').exec(text);
  if (ends) spec[/以上|min/i.test(ends[3]) ? 'minimum' : 'maximum'] ??= Number(ends[1]);
  const signed = new RegExp(`^\\D{0,12}?(-${NUMBER})\\s*${UNIT}\\s*[~至到]\\s*(-?${NUMBER})\\s*${UNIT}$`).exec(text);
  if (signed) return { minimum: Number(signed[1]), maximum: Number(signed[3]), unit: signed[4] || signed[2] };
  const between = new RegExp(`(?<![\\w.-])(${NUMBER})\\s*${UNIT}\\s*(?:[~～至到-])\\s*(${NUMBER})(?![\\d.]*-)\\s*${UNIT}`).exec(text);
  if (between && Number(between[1]) < Number(between[3])) {
    spec.minimum ??= Number(between[1]);
    spec.maximum ??= Number(between[3]);
  }
  // 开头单独写的一个数，落在上下限中间，就是目标值。后面另写了“0 到 2”这样一段的，压在边上也算。
  const first = new RegExp(`^\\D{0,12}?(${NUMBER})\\s*${UNIT}`).exec(text);
  const value = first && Number(first[1]);
  const apart = between && first && first[0].length <= between.index;
  if (spec.target === undefined && first && (apart ? value >= spec.minimum && value <= spec.maximum : value > spec.minimum && value < spec.maximum)) spec.target = value;
  return { ...spec, unit: unit || between?.[4] || between?.[2] || ends?.[2] || first?.[2] };
}

// plus、minus 和写明正负的上下偏差都换成 +0.1/-0.2 的样子。
function withSigns(text) {
  return text
    .replace(/c\/o|℅/g, '%').replace(/≦/g, '≤').replace(/≧/g, '≥')
    .replace(new RegExp(`\\bbetween\\s+(${NUMBER})\\s+and\\s+(${NUMBER})`, 'i'), '$1~$2')
    .replace(new RegExp(`(?<=\\d[^\\d]{0,8})\\(?\\s*(?:-\\s*(${NUMBER})|(?<![\\d.])0)\\s*[/~]\\s*\\+\\s*(${NUMBER})\\s*\\)?`), (all, lower = 0, upper) => `+${upper}/-${lower}`)
    .replace(/plus\s*(?:\/|or)\s*minus|\+\s*\/\s*-(?=\s*\d)/i, '±')
    .replace(/\bplus\s+(?=\d)/i, '+')
    .replace(/[\s,]*(?:and\s+)?\bminus\s+(?=\d)/i, '/-')
    .replace(new RegExp(`上(?:偏差|差)[\\s:为]*\\+?\\s*(${NUMBER})[^\\d+-]*下(?:偏差|差)[\\s:为]*(?:-\\s*(${NUMBER})|0(?![.\\d]))`), (all, upper, lower = 0) => `+${upper}/-${lower}`);
}

const tidy = (value) => Number(value.toFixed(6));

function range(base, lower, upper, unit) {
  return { target: Number(base), minimum: tidy(Number(base) + lower), maximum: tidy(Number(base) + upper), unit };
}

function tidyUp({ target = null, minimum = null, maximum = null, unit }) {
  const known = [target, minimum, maximum].some((value) => value !== null);
  return { target, minimum, maximum, unit: known && unit && !NOT_UNIT.test(unit) ? unit : null };
}

// 读“φ10.2 +0.1/-0”“5±0.1mm”“9.5~10.5kA”“≥8.5kN”这几种写法，没写到的留空。
export function readSpecText(text) {
  // 千分位的逗号先去掉，中文逗号是断句，不动。“12,5”是小数还是两个数、“1 200”是不是一千二，说不准，留空让人填。
  const raw = String(text ?? '').slice(0, MAX_TEXT).replace(/(?<=\d),(?=\d{3}(?!\d))/g, '');
  if (/\d,\d/.test(raw) || /(?<![\d.])\d{1,3}\s\d{3}(?![\d.])/.test(raw)) return tidyUp({});
  const clean = withSigns(cleanText(raw));
  for (const [pattern, read] of PATTERNS) {
    const match = pattern.exec(clean);
    if (!match) continue;
    const spec = read(match);
    // “15±10%”说不准是加减 10 还是加减一成，留空让人填。
    if (!spec) return tidyUp({});
    if (!(spec.minimum > spec.maximum)) return tidyUp(spec);
  }
  return tidyUp(readPieces(clean));
}
