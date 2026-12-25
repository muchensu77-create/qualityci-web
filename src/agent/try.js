// “作业指导书的上限改成 0，版本升到 B，能过吗”：认出要试着改哪份、哪一项、改成什么。只认这一种说法。
const DOCS = [
  ['CONTROL_PLAN', /控制计划/], ['SOP', /作业指导书|指导书|作业书|SOP/i], ['INSPECTION_RECORD', /检验记录|检查记录/],
  ['PFMEA', /风险分析|P?FMEA/i], ['PROCESS_FLOW', /过程流程图|流程图/], ['CHANGE', /变更单|ECO|ECN/i],
];
const FIELDS = [
  ['上限', /上限|最大值/, 'number'], ['下限', /下限|最小值/, 'number'], ['目标值', /目标值|标准值/, 'number'], ['修订日期', /修订日期|日期/, 'date'],
  ['版本', /版本号?|版次/, 'revision'], ['单位', /单位/, 'text'], ['控制方法', /控制方法|检查方法/, 'text'], ['频次', /频次|频率/, 'text'], ['反应计划', /反应计划/, 'text'],
];
const MOVES = '(?:都|也|再|先)?(?:改成|改为|改到|改(?=\\s*\\d)|设为|设成|写成|降到|降为|提到|提高到|升到|升为|升成|换成|换到|调到|调成|放宽到|收紧到|变成|定成|定为)';
const VALUES = {
  number: /^\s*(-?\d+(?:\.\d+)?)/, revision: /^\s*(?:第\s*)?([A-Za-z]{0,2}\d{0,3}(?:\.\d+)?)/,
  date: /^\s*(\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2})/, text: /^\s*[“"]?([^，,。；;？?”"]+?)[”"]?(?=[，,。；;？?]|(?:能|可以|行|会|还)|[吗呢吧]|$)/,
};

export const docsIn = (text) => DOCS.filter(([, pattern]) => pattern.test(text)).map(([type]) => type);
export const triesChange = (said) => new RegExp(MOVES).test(said) && !/为什么|为啥|怎么|如何|谁/.test(said);

// 没说哪份文件的 docType 为空，后面按现在对不上的那一份算。
export function readEdits(said) {
  const edits = [];
  let docType = null;
  for (const clause of said.split(/[，,。；;、]|然后|并且|而且/)) {
    const move = new RegExp(MOVES).exec(clause);
    const [before, after] = move ? [clause.slice(0, move.index), clause.slice(move.index + move[0].length)] : [clause, ''];
    const cited = /引用的?(作业指导书|指导书|SOP|控制计划)/i.exec(before);
    docType = cited ? 'INSPECTION_RECORD' : docsIn(before).at(-1) ?? docType;
    if (!move) continue;
    const [label, , kind] = cited ? [`引用的${docsIn(cited[1])[0] === 'SOP' ? '作业指导书' : '控制计划'}`, null, 'revision']
      : FIELDS.find(([, pattern]) => pattern.test(before)) ?? (/^\s*[A-Za-z0-9.]+\s*版/.test(after) ? ['版本', null, 'revision'] : []);
    const to = kind && VALUES[kind].exec(after)?.[1]?.trim();
    if (to) edits.push({ docType, label, to });
  }
  return edits;
}
