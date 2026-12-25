import { button, h } from './dom.js';

const drawer = document.getElementById('drawer');
let opener = null;

export function closeDrawer() {
  if (drawer.hidden) return;
  drawer.hidden = true;
  drawer.replaceChildren();
  delete drawer.dataset.kind;
  opener?.focus?.();
  opener = null;
}

export function openDrawer(kind, title, subtitle, ...content) {
  if (drawer.hidden) opener = document.activeElement;
  const heading = h('h2', { id: 'drawer-title' }, title);
  const close = button('关闭', closeDrawer);
  drawer.replaceChildren(
    h('div', { className: 'drawer-head' }, h('div', {}, heading, subtitle && h('p', {}, subtitle)), close),
    ...content.filter(Boolean),
  );
  drawer.dataset.kind = kind;
  drawer.setAttribute('aria-labelledby', 'drawer-title');
  drawer.hidden = false;
  close.focus({ preventScroll: true });
}

export const drawerKind = () => (drawer.hidden ? null : drawer.dataset.kind);

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.isComposing) closeDrawer();
});
