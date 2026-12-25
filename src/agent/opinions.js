export const ROLE_NAMES = { quality: '质量负责人', process: '工艺负责人' };
export const ROLES = Object.keys(ROLE_NAMES);

const SIGNERS = { 质量: 'quality', 工艺: 'process' };
const REFUSES = /不同意|不批准|不认可|不通过|不行|不可以|驳回|反对|拒绝/;
const AGREES = /同意|批准|认可|通过|没意见|没问题|可以|ok/i;
const EVERYONE = /都|两位|两个|全部|一起/;
// 问句、假设、要求都不是表态。
const NOT_STATED = /为什么|为啥|怎么|如何|要是|如果|假如|万一|会(?!签)|以后|之后|了没|有没有|没有(?=同意|批准)|还没|才|必须|需要|要先|应该|得先|请|让|叫|等(?!负责人)|什么|谁|哪|能不能|能否|是不是|是否|可不可以|行不行|同不同意|吗|呢|[?？]/;
// 去掉角色、表态和这些虚字以后还剩一截的，说的是别的事，例如“控制计划的工艺参数没问题”。
const FILLER = /质量|工艺|负责人|工程师|经理|主管|部门?|方面|这边|那边|两位|两个|全部|一起|我们?|他们?|已经?|也|都|和|与|跟|、|表示|说|这个|这次|方案|修改|改动|改|按|照|了|的|就|是|[：:！!。.\s]|吧|啦|[A-Z]{2,}-[\w-]+/g;
const REASON = /(?:理由|原因|因为)(?:是|：|:)?\s*(.+)$/;

const isStatement = (clause) => !NOT_STATED.test(clause) && clause.replace(REFUSES, '').replace(AGREES, '').replace(FILLER, '').length <= 2;

// 一句话里两个角色意见不同，就分开各算各的。没有人表态返回空。
export function readSigning(given) {
  // “我是质量负责人，我同意”，角色和表态分在两句里，并成一句。
  const said = given.replace(/我是((?:质量|工艺)[^，,。\s]{0,4})[，,\s]+我?/, '$1');
  const cut = REASON.exec(said);
  if (cut && /^(?:什么|啥)|[?？]$|吗$/.test(cut[1])) return null;
  const body = (cut?.index ? said.slice(0, cut.index) : said).replace(/(同意|批准|意见|问题)(?=质量|工艺)/g, '$1，');
  const opinions = {};
  const both = EVERYONE.test(body) && !/质量|工艺/.test(body.replace(/质量.{0,6}工艺|工艺.{0,6}质量/, ''));
  for (const clause of body.split(/[，,。；;！!\n]|但是|不过|而/)) {
    const opinion = REFUSES.test(clause) ? '不同意' : AGREES.test(clause) ? '同意' : null;
    if (!opinion || !isStatement(clause)) continue;
    const named = Object.keys(SIGNERS).filter((key) => clause.includes(key));
    for (const key of named.length ? named : both ? Object.keys(SIGNERS) : []) opinions[SIGNERS[key]] = opinion;
  }
  if (!Object.keys(opinions).length) return null;
  const refused = Object.values(opinions).includes('不同意');
  return { ...opinions, reason: refused && cut ? (cut.index ? cut[1] : cut[1].split(/[，,。]/)[0]).slice(0, 200) : '' };
}

// “同意”“好的”“就这么办”，没说是哪一位。
export const agreesUnnamed = (said) => /^(?:我们?|嗯|行)?[，,\s]*(?:同意|好的?|行|可以|没问题|没意见|就这么办|就这样(?:办|改)?|按(?:这个|方案)(?:来|改|办)|同意(?:这个|这份)?方案|确认|通过|批准|改吧|okay|ok)[了吧啊呀的。.！!\s]*$/i.test(said);

// 同一个人后说的算数。signed 是 qci_approval 里这次核对的几行，先说的在前。
export function tally(opinions, signed = []) {
  const said = {};
  for (const item of signed) for (const role of ROLES) if (item[`${role}_opinion`]) said[role] = item[`${role}_opinion`];
  for (const role of ROLES) if (opinions[role]) said[role] = opinions[role];
  return said;
}

export const namesOf = (roles) => roles.map((role) => ROLE_NAMES[role]).join('、');
