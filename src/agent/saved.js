import { parseJson } from './bundle.js';

const SHARED = /^\/#share-s[0-9a-f]{40}$/;
const DEMO = /^(?:M001|M018|K001)$/;

// 网页收下这次核对，会给一个打开它的地址。网页没开、报错或者没回话的，案例给案例页，自己的文件给首页。
function linkText(site, page, shared) {
  const { path } = parseJson(shared, {});
  if (SHARED.test(path)) return `[打开完整网页${page.stage === 'after' ? '，下载改好的文件' : '看这次核对'}](${site}${path})`;
  return `[打开完整网页](${site}/${DEMO.test(page.caseId) ? `#demo-${page.caseId}` : ''})`;
}

// 存库的两个节点出错也不会打断对话，这里看它们存上了没有，没存上就在回复末尾说一声。
// site 是网页的网址，没填就没有链接；page 是传给网页的那一份，这句话没有新结果时是空的。
export function run({ reply, has_result: hasResult, has_approval: hasApproval, result_saved: resultSaved, approval_saved: approvalSaved, site = '', page = '', shared = '' }) {
  const lost = (hasResult && resultSaved !== true) || (hasApproval && approvalSaved !== true);
  if (lost) return { reply: `${reply}\n\n这次没存上，请再说一遍。` };
  const sent = site ? parseJson(page) : null;
  return { reply: sent ? `${reply}\n\n${linkText(site, sent, shared)}` : reply };
}
