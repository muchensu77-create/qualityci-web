import { spaced } from '/core/normalize.js';

export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'data') Object.assign(node.dataset, value);
    else if (key in node && key !== 'list' && typeof value !== 'string') node[key] = value;
    else node.setAttribute(key === 'className' ? 'class' : key, value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

export const button = (label, onclick, props = {}) => h('button', { type: 'button', className: 'button', onclick, ...props }, label);

// 编号和日期里有短横线，不让浏览器在那里换行。
export function prose(text) {
  return spaced(text).split(/([A-Za-z0-9._]+(?:-[A-Za-z0-9._]+)+)/).map((part, index) => (index % 2 ? h('span', { className: 'code' }, part) : part));
}

export const writer = (by) => h('span', { className: 'writer' }, by === 'doubao' ? '豆包写的' : '程序生成');

const notice = document.getElementById('notice');

export function showError(error) {
  notice.textContent = error.message || String(error);
  notice.hidden = false;
  notice.scrollIntoView({ block: 'nearest' });
}

export function clearError() {
  notice.hidden = true;
}

export function clock(iso, withDate = false) {
  const options = { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Shanghai' };
  if (withDate) Object.assign(options, { month: 'numeric', day: 'numeric' });
  return new Date(iso).toLocaleString('zh-CN', options);
}
