import { parseJson, uncheckedIn, waitsRecord } from './bundle.js';
import { dated } from './dated.js';
import { ROLE_NAMES, ROLES } from './opinions.js';

// 文件还没收齐时也存一行，等下一份来了接着攒。查记录、签字、问能不能放行都不看这种行。
export const COLLECTING = '收文件中';

const newestFirst = (rows, key) => (Array.isArray(rows) ? rows : []).filter((item) => item?.run_id).sort((a, b) => String(b[key]).localeCompare(String(a[key])));

// 存下来的核对，新的在前。pending 是正在攒的那一批，攒的时候又核对过别的就不算了。
export function readRuns(history) {
  const rows = newestFirst(parseJson(history, []), 'run_id');
  return { runs: rows.filter((item) => item.gate !== COLLECTING).slice(0, 10), pending: rows[0]?.gate === COLLECTING ? rows[0] : null };
}

// 某一次核对的表态，先说的在前。
export const signedFor = (signed, run) => newestFirst(parseJson(signed, []), 'signed_at').filter((item) => item.run_id === run?.run_id).reverse();

export function listRuns(runs) {
  if (!runs.length) return '还没有核对记录。发“看焊渣案例”先走一遍，或者把文件发来。';
  const rows = runs.map((item) => `- **${item.checked_at}** ${item.change_no || item.case_no}，${item.stage_no === 'after' ? '改好后复核' : '第一次核对'}，${item.gate === 'CLEAR' ? '7 条都对得上' : `不放行：${item.failed_rules}`}，编号 ${item.run_id}`);
  return `最近 ${runs.length} 次核对：\n\n${rows.join('\n')}\n\n把核对编号发给我，可以再看那一次的结果。`;
}

export function releaseText(last) {
  const rules = last.failed_rules?.match(/R00\d/g) ?? [];
  const rest = [rules.length && `${rules.join('、')} 没过`, ...uncheckedIn(last)].filter(Boolean).join('，');
  const about = `${last.checked_at} 核对的 ${last.change_no || last.case_no}`;
  return last.gate === 'CLEAR' ? `${about}，7 条都对得上。能不能放行，由负责人定。` : `**不放行。**\n\n${about}，${rest}。${waitsRecord(last) ? '重新检验以后把新的检验记录发来，' : '先改好'}再核对一遍，7 条都对得上以后由负责人定。`;
}

// 改好以后的那次核对，连着它改之前的那次：方案在前一次里，谁几点同意也记在前一次名下。
// 改好以后又补发了新的检验记录，7 条都对得上的，也从那次改好的往前找。
export function repairOf(last, runs, signed) {
  const parentOf = (run) => runs.find((item) => item.run_id === run?.parent_run_id);
  let after = last;
  for (let i = 0; i < runs.length && last?.gate === 'CLEAR' && after && after.stage_no !== 'after'; i += 1) after = parentOf(after);
  const before = after?.stage_no === 'after' && after.change_no === last.change_no ? parentOf(after) : null;
  const plan = dated(parseJson(before?.plan_json), after?.checked_at?.slice(0, 10));
  if (!plan?.changes?.length) return null;
  const said = signedFor(signed, before);
  const agreed = ROLES.map((role) => ({ name: ROLE_NAMES[role], at: said.findLast((item) => item[`${role}_opinion`] === '同意')?.signed_at ?? '' }));
  return { plan, agreed, renewed: after !== last };
}

// 旧零件要不要隔离，看方案里写的那段日期；改好以后方案在前一次核对里。
export function holdText(last, runs, signed) {
  const hold = (parseJson(last.plan_json) ?? repairOf(last, runs, signed)?.plan)?.hold;
  if (!hold && last.gate === 'CLEAR') return '这次核对 7 条都对得上，没有要换版的文件，也就没有要隔离的零件。';
  if (!hold) return '这次的方案没有换作业指导书或控制计划，没有要隔离的那批零件。变更批准以后按旧文件做过的零件，由质量负责人查生产记录来定。';
  return `${hold.from} 变更批准，${hold.to} 换版，这期间按旧文件做的零件要隔离，按改好的规格复检。做了多少件，按这两个日期查生产记录。这一项不在 7 条规则里，文件都对得上也要做。`;
}
