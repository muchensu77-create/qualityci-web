import { DOC_ABBR, DOC_LABELS } from '/core/constants.js';
import { spaced } from '/core/normalize.js';
import { api } from './api.js';
import { currentSession } from './check.js';
import { button, h, prose, writer } from './dom.js';
import { openDrawer } from './drawer.js';

const ABOUT_CHECK = ['哪份文件没跟上', '作业指导书上限改成 0，还有哪几条过不了', '特殊特性是什么'];
const ABOUT_TERMS = ['特殊特性是什么', '反应计划要写什么', '豁免要写全哪几项'];
const TYPES = Object.fromEntries([...Object.entries(DOC_LABELS), ...Object.entries(DOC_ABBR)].map(([type, label]) => [label, type]));
const PLACES = new RegExp(`((?:${Object.keys(TYPES).join('|')})\\s*第\\s*\\d+\\s*行|R00[1-7]|评测页)`);

// 回答里的文件行号和规则号可以点回对照台。
function linked(text) {
  const session = currentSession();
  return spaced(text).split(PLACES).flatMap((part, index) => {
    if (index % 2 === 0) return prose(part);
    if (part === '评测页') return h('a', { href: '#bench' }, part);
    if (!session) return prose(part);
    if (part.startsWith('R00')) return button(part, () => session.pickRule(part), { className: 'plain' });
    const [, label, line] = /^(.+?)\s*第\s*(\d+)/.exec(part);
    return button(part, () => session.openLine(TYPES[label], Number(line)), { className: 'plain' });
  });
}

export async function showChat(checkId) {
  const talk = h('div', { className: 'talk', 'aria-live': 'polite' });
  const body = h('div', { className: 'drawer-body' }, talk);
  const input = h('textarea', { rows: 1, maxLength: 500, 'aria-label': '问题' });
  const send = h('button', { type: 'submit', className: 'button main' }, '发送');
  const asks = h('div', { className: 'asks' }, (checkId ? ABOUT_CHECK : ABOUT_TERMS).map((text) => button(text, () => ask(text))));
  const form = h('form', { className: 'ask', onsubmit: (event) => { event.preventDefault(); ask(input.value); } }, input, send);

  const bubbleOf = (role, text) => h('div', { className: role === 'user' ? 'mine' : 'reply' }, role === 'user' ? text : linked(text));
  const loading = api.messages(checkId).then((messages) => {
    talk.prepend(...messages.map(({ role, content }) => bubbleOf(role, content)));
    body.scrollTop = body.scrollHeight;
  });

  function add(role, text) {
    const bubble = bubbleOf(role, text);
    talk.append(bubble);
    body.scrollTop = body.scrollHeight;
    return bubble;
  }

  async function ask(raw) {
    const question = raw.trim();
    if (!question || send.disabled) return;
    add('user', question);
    input.value = '';
    send.disabled = true;
    const reply = add('assistant', '…');
    // 等以前的问答取回来再发，免得取回来的里面已经有这一句。
    await loading.catch(() => {});
    try {
      const { text, by, terms = [] } = await api.ask(checkId, question, currentSession()?.trialEdits() ?? [], (partial) => {
        reply.textContent = partial;
        body.scrollTop = body.scrollHeight;
      });
      reply.replaceChildren(...linked(text), writer(by));
      if (terms.length) reply.append(h('details', {}, h('summary', {}, `术语 ${terms.map((term) => term.title).join('、')}`), terms.map((term) => h('p', {}, term.text, term.example ?? ''))));
    } catch (error) {
      reply.textContent = error.message;
    }
    send.disabled = false;
    body.scrollTop = body.scrollHeight;
    input.focus();
  }

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  openDrawer('chat', '问答', null, body, asks, form);
  input.focus();
  await loading;
}
