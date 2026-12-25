import { startHeat } from './heat.js';
import { asset } from './media.js';
import { sound } from './sound.js';
import { SHEET_WORDS, WORDS } from './words.js';

const intro = document.getElementById('intro');
const $ = (query, root = intro) => root.querySelector(query);
const $$ = (query, root = intro) => [...root.querySelectorAll(query)];
const stage = $('.stage');
const still = matchMedia('(prefers-reduced-motion: reduce)');
const tall = matchMedia('(max-aspect-ratio: 4/5)');
const films = Object.fromEntries($$('[data-film]').map((node) => [node.dataset.film, node]));
const files = Object.fromEntries($$('.file').map((node) => [node.dataset.file, node]));
const heat = startHeat($('.heat'), tall);

// 画面里各样东西的位置，按画面宽高的百分比：横、竖、宽、高、角度。
const PLACES = {
  wide: {
    one: [53.75, 38, 24, 29, -8], title: [41.8, 37.3, 17, 9, -2], sop: [42.4, 49, 14, 31.7, 0],
    change: [27.04, 42.5, 14, 31.7, -5], flow: [57.9, 23.5, 14, 31.7, 4], pfmea: [73.6, 26.5, 14, 31.7, -5], control: [89.8, 50.5, 14, 31.7, 5], record: [73.4, 76.7, 14, 31.7, -6],
  },
  tall: {
    one: [35.1, 39.3, 33, 12.5, -3], title: [18.9, 33.5, 31, 5.4, -2], sop: [20.1, 40.4, 28.2, 18.4, 0],
    change: [18.2, 19.8, 28.2, 18.4, -4], flow: [50, 19.2, 28.2, 18.4, 3.5], pfmea: [81.9, 20, 28.2, 18.4, -4], control: [84.2, 40, 28.2, 18.4, 3], record: [53.2, 62.7, 28.2, 18.4, -5],
  },
};
// 每份文件要看的那一处，按纸的宽高算。
const SHEETS = {
  change: { at: [.84, .54] }, flow: { at: [.79, .645] }, pfmea: { at: [.84, .54] }, control: { at: [.84, .54] },
  record: { at: [.533, .784, .088, .042] }, sop: { edition: [.427, .2385, .075, .026] },
};
// 影片里红绳绷断前最后一帧的时刻，停在这里等人找出那一份。
const TAUT = 57.5 / 30;
const FILM_WAIT = 8000;

const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });
const once = (node, name) => new Promise((done) => { node.addEventListener(name, done, { once: true }); });
// 每进一步加一；跳过或重来以后，前一步没走完的动作就此作废。
let turn = 0;

/* ---------- 画面 ---------- */

function place(node, [x, y, width, height, angle]) {
  for (const [name, value] of Object.entries({ px: `${x}%`, py: `${y}%`, pw: `${width}%`, ph: `${height}%`, pr: `${angle}deg` })) node.style.setProperty(`--${name}`, value);
}

// 窗口大小换算成页面要用的几个数。
function measure() {
  const [width, height] = [innerWidth / 100, innerHeight / 100];
  const unit = Math.max(width, (tall.matches ? .461539 : 1.6) * height);
  const { style } = intro;
  style.setProperty('--vh', `${height}px`);
  style.setProperty('--k', unit * 100 / (tall.matches ? 390 : 1440));
  style.setProperty('--fit', Math.min(1, (innerHeight - 178) / (157 * unit)));
}

function arrange() {
  measure();
  const places = PLACES[tall.matches ? 'tall' : 'wide'];
  for (const node of $$('[data-ring]')) place(node, places[node.dataset.ring]);
  for (const [name, node] of Object.entries(files)) place(node, places[name]);
  for (const [name, film] of Object.entries(films)) {
    const source = asset(`${tall.matches ? 'tall' : 'wide'}_${name}.mp4`);
    if (film.getAttribute('src') !== source) film.src = source;
  }
}

function go(state, shot) {
  intro.dataset.state = state;
  if (!shot) return;
  intro.dataset.shot = shot;
  intro.dataset.view = { whole: 'broken', broken: 'broken', fixed: 'fixed' }[shot] ?? 'start';
}

async function ready(film, from = 0) {
  if (still.matches || film.error) return false;
  // 不等“能播了”的通知，直接播：苹果手机和火狐重看时都不会主动发这个通知。
  if (from === 0 || Math.abs(film.currentTime - from) > .05) film.currentTime = from;
  const moving = await Promise.race([film.play().then(() => true, () => false), pause(FILM_WAIT).then(() => false)]);
  if (!moving) film.pause();
  return moving;
}

let filmSound = null;

// 放到指定时刻停住；没给时刻就放完。
function reach(film, stop) {
  const done = stop
    ? new Promise((resolve) => {
      const look = () => {
        if (film.currentTime < stop - .02 && !film.ended && !film.paused) { requestAnimationFrame(look); return; }
        film.pause();
        resolve();
      };
      look();
    })
    : once(film, 'ended');
  return Promise.race([done, once(film, 'error'), once(film, 'emptied'), pause((film.duration + 2) * 1000)]);
}

// 影片的首尾两帧和前后两张静止画面是同一个画面，放完换成清楚的大图。声音从影片真正动起来那一刻开始。
async function show(name, shot, { from = 0, stop } = {}) {
  const mine = turn;
  const film = films[name];
  const moving = await ready(film, from);
  if (mine !== turn) { film.pause(); return false; }
  filmSound = sound.play(name, { at: moving ? film.currentTime : from, stop });
  if (!moving) {
    intro.dataset.shot = shot;
    return true;
  }
  film.classList.add('playing');
  await reach(film, stop);
  if (document.hidden) sound.hush(filmSound);
  if (mine !== turn) return false;
  intro.dataset.shot = shot;
  await pause(60);
  film.classList.remove('playing');
  return mine === turn;
}

/* ---------- 字幕 ---------- */

const sayNode = $('.say');
let saying = 0;

// quick：整句直接出现，用在回到原来那句话的时候。文字里的换行照样换行。
async function say(text, { quick = false } = {}) {
  saying += 1;
  const mine = saying;
  sound.lift();
  if (sayNode.textContent) {
    sayNode.classList.add('off');
    await pause(still.matches ? 0 : 120);
    if (mine !== saying) return;
  }
  const letters = [...text].map((letter) => (letter === '\n' ? document.createElement('br') : Object.assign(document.createElement('i'), { textContent: letter })));
  sayNode.replaceChildren(...letters);
  sayNode.classList.remove('off');
  if (still.matches || quick) {
    for (const letter of letters) letter.classList.add('in');
    return;
  }
  for (const letter of letters) {
    letter.classList.add('in');
    const stop = /^[，。：？]$/.test(letter.textContent);
    if (stop) sound.lift();
    else sound.write();
    await pause(stop ? 240 : 78);
    if (mine !== saying) return;
  }
  sound.lift();
}

function hushTalk() {
  saying += 1;
  sound.lift();
  sayNode.replaceChildren();
  for (const node of $$('.words > :not(.say)')) node.hidden = true;
}

function offer(name) {
  const node = $(`.words [data-do="${name}"]`);
  (node.closest('.ending') ?? node).hidden = false;
  node.classList.add('next');
  node.focus({ preventScroll: true, focusVisible: false });
}

/* ---------- 手电筒 ---------- */

const beams = $$('.beam');
const zoom = () => stage.getBoundingClientRect().width / stage.offsetWidth;
let held = 0;

function aim(x, y) {
  for (const beam of beams) {
    beam.style.setProperty('--x', `${x}px`);
    beam.style.setProperty('--y', `${y}px`);
  }
}

// 鼠标一秒能报上百次位置，每画一帧只取最后一次。
let latest = null;
function point(event) {
  if (event.pointerType === 'touch') return;
  if (!latest) requestAnimationFrame(() => { follow(latest); latest = null; });
  latest = event;
}

function follow(event) {
  const box = stage.getBoundingClientRect();
  held = performance.now();
  intro.classList.add('torch');
  const lit = files.sop.getBoundingClientRect();
  const off = Math.hypot(event.clientX - lit.left - lit.width / 2, event.clientY - lit.top - lit.height / 2) / lit.width;
  $('.beam[data-beam="broken"]').style.setProperty('--full', Math.min(1, Math.max(0, off - .8)));
  aim((event.clientX - box.left) / zoom(), (event.clientY - box.top) / zoom());
}

// 片头没人动鼠标时，光自己在线索附近慢慢晃。
function drift(now) {
  if (intro.dataset.state === 'gate' && now - held > 2600) {
    const [x, y] = PLACES[tall.matches ? 'tall' : 'wide'].one;
    const t = now / 1000;
    aim((x + Math.sin(t * .7) * 9) / 100 * stage.clientWidth, (y + Math.sin(t * .93 + 1) * 5.4) / 100 * stage.clientHeight);
  }
}

/* ---------- 线索 ---------- */

const clues = $$('.clues li');

async function draw(node) {
  const svg = $('svg', node);
  const path = $('path', node);
  const box = svg.viewBox.baseVal;
  const total = path.getTotalLength();
  let long = 0;
  let last = null;
  for (let i = 0; i <= 80; i += 1) {
    const point = path.getPointAtLength(total * i / 80);
    if (last) long += Math.hypot((point.x - last.x) * svg.clientWidth / box.width, (point.y - last.y) * svg.clientHeight / box.height);
    last = point;
  }
  node.style.setProperty('--dash', `${Math.ceil(long) + 6}px`);
  void svg.getBoundingClientRect();
  sound.play('circle');
  node.classList.add('on');
  await pause(still.matches ? 0 : 480);
}

// 圈出来的字飞到右上角，钉进线索格。
async function collect(index, from) {
  const slot = clues[index];
  const start = from.getBoundingClientRect();
  const end = slot.getBoundingClientRect();
  if (!still.matches) {
    const copy = slot.cloneNode(true);
    copy.className = 'found';
    const holder = Object.assign(document.createElement('ol'), { className: 'clues' });
    holder.append(copy);
    Object.assign(holder.style, { left: `${end.left}px`, top: `${end.top}px`, right: 'auto', opacity: 1, zIndex: 7 });
    copy.style.animation = 'none';
    intro.append(holder);
    const shift = `translate(${start.left + start.width / 2 - end.left - end.width / 2}px, ${start.top + start.height / 2 - end.top - end.height / 2}px)`;
    await holder.animate([{ transform: `${shift} scale(1.7)`, opacity: 0 }, { transform: `${shift} scale(1.7)`, opacity: 1, offset: .2 }, { transform: 'none', opacity: 1 }], { duration: 560, easing: 'cubic-bezier(.5, 0, .2, 1)' }).finished;
    holder.remove();
  }
  slot.classList.add('found');
}

/* ---------- 拿近了看 ---------- */

const look = $('.look');
const paper = $('.paper', look);
const halves = $$('.half img', paper);
const thread = $('.thread');
let putBack = null;

function mark(node, [x, y, width = 0, height = 0]) {
  for (const [name, value] of Object.entries({ mx: x, my: y, mw: width, mh: height })) node.style.setProperty(`--${name}`, `${value * 100}%`);
}

function onDesk(file) {
  const [from, to] = [file.getBoundingClientRect(), paper.getBoundingClientRect()];
  const x = from.left + from.width / 2 - to.left - to.width / 2;
  const y = from.top + from.height / 2 - to.top - to.height / 2;
  return `translate(${x}px, ${y}px) rotate(${file.style.getPropertyValue('--pr')}) scale(${file.offsetWidth * zoom() / paper.offsetWidth})`;
}

async function lift(name) {
  for (const node of $$('.on', look)) node.classList.remove('on');
  thread.classList.remove('on');
  paper.classList.remove('near');
  for (const image of halves) image.src = asset(`papers/${name}.webp`);
  const { at, edition } = SHEETS[name];
  if (at) {
    mark($('.cited'), at);
    mark($('.ok', paper), at);
  }
  if (edition) mark($('.edition'), edition);
  paper.style.visibility = 'hidden';
  look.hidden = false;
  await Promise.all(halves.map((image) => image.decode().catch(() => {})));
  paper.style.visibility = '';
  look.classList.add('open');
  sound.play('paper_up');
  if (!still.matches) await paper.animate([{ transform: onDesk(files[name]) }, { transform: 'none' }], { duration: 430, easing: 'cubic-bezier(.2, .75, .2, 1)' }).finished;
}

async function lower(name) {
  // 拍下的那一声在音效第 0.18 秒，晚一点放，和纸落到桌面对上。
  setTimeout(() => sound.play('paper_down'), still.matches ? 0 : 110);
  look.classList.remove('open');
  if (!still.matches) await paper.animate([{ transform: 'none' }, { transform: onDesk(files[name]) }], { duration: 300, easing: 'cubic-bezier(.5, 0, .7, .4)' }).finished;
  look.hidden = true;
}

async function dismiss() {
  if (!still.matches) await look.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260 }).finished;
  look.hidden = true;
  look.classList.remove('open');
}

// 红绳从 A 垂下来，绕过表格下方的空白，从右边勾住 B 版，不压字。
function tie(from, to) {
  const box = look.getBoundingClientRect();
  const [a, b] = [from.getBoundingClientRect(), to.getBoundingClientRect()];
  const [ax, ay] = [a.left - box.left + a.width * .5, a.bottom - box.top - 2];
  const [bx, by] = [b.right - box.left - 2, b.top - box.top + b.height * .55];
  const row = b.height;
  const path = tall.matches
    ? `M${ax + a.width * .5} ${ay - a.height * .4} C${bx + row * 3} ${ay - 10} ${bx + row * 3.6} ${by - row * 1.5} ${bx} ${by}`
    : `M${ax} ${ay} C${ax + row * .6} ${by + row * 4.4} ${bx - row * 5} ${by + row * 3.6} ${bx + row * .6} ${by + row * 2.5} S${bx + row * 1.9} ${by + row * .1} ${bx} ${by}`;
  for (const query of ['mask path', '.shade', '.core']) $(query, thread).setAttribute('d', path);
  // 沿着绳子一股一股斜着画，拧成麻绳的样子。
  const core = $('.core', thread);
  const thick = parseFloat(getComputedStyle(core).strokeWidth);
  const strands = { twist: '', shine: '' };
  for (let at = 0; at < core.getTotalLength(); at += thick * .74) {
    const [p, q] = [core.getPointAtLength(at), core.getPointAtLength(at + 1)];
    const turned = Math.atan2(q.y - p.y, q.x - p.x) + .72;
    const [dx, dy] = [Math.cos(turned) * thick * .56, Math.sin(turned) * thick * .56];
    strands.twist += `M${p.x - dx} ${p.y - dy}L${p.x + dx} ${p.y + dy}`;
    strands.shine += `M${p.x - dx * .7} ${p.y - dy * .7}L${p.x + dx * .1} ${p.y + dy * .1}`;
  }
  for (const [name, d] of Object.entries(strands)) $(`.${name}`, thread).setAttribute('d', d);
}

/* ---------- 一步一步 ---------- */

async function lightUp() {
  const mine = ++turn;
  sound.unlock();
  sound.play('lamp');
  sound.loop('room', 2);
  go('light');
  await pause(still.matches ? 0 : 440);
  if (mine !== turn) return;
  go('drop');
  if (!(await show('opening', 'start'))) return;
  if (!still.matches) heat.start();
  sound.loop('ember', .9);
  go('clue');
  const ring = $('[data-ring="one"]');
  await Promise.all([say(WORDS.clue), pause(700).then(() => mine === turn && draw(ring))]);
  if (mine !== turn) return;
  ring.classList.add('ready');
  offer('find');
}

async function pullBack() {
  if (intro.dataset.state !== 'clue') return;
  const mine = ++turn;
  const ring = $('[data-ring="one"]');
  ring.classList.remove('ready');
  hushTalk();
  heat.stop();
  sound.endLoop('ember', .8);
  ring.classList.remove('on');
  go('rise');
  intro.dataset.view = 'broken';
  if (!(await show('break', 'whole', { stop: TAUT }))) return;
  go('first', 'whole');
  await say(WORDS.askFirst);
  if (mine === turn) hintAt([[12000, () => files.sop.classList.add('hint')]]);
}

let hints = [];

// 停在一处太久才给提示：先给方向，再给位置。
function hintAt(list) {
  hints.forEach(clearTimeout);
  const mine = turn;
  hints = list.map(([ms, act]) => setTimeout(() => { if (mine === turn) act(); }, ms));
}

// 找对了：红绳当场绷断，灯收到这一份上。
async function snap() {
  const mine = ++turn;
  hintAt([]);
  hushTalk();
  files.sop.classList.remove('hint');
  files.sop.classList.add('solved');
  for (const node of $$('.file.seen')) node.classList.remove('seen');
  go('snap');
  if (!(await show('break', 'broken', { from: TAUT }))) return;
  go('desk', 'broken');
  sound.play('clue');
  await Promise.all([draw($('[data-ring="title"]')), collect(0, files.sop), say(WORDS.found)]);
  await pause(1100);
  if (mine !== turn) return;
  search();
}

async function search(quick = false) {
  const mine = turn;
  go('search');
  await say(WORDS.askNext, { quick });
  if (mine !== turn) return;
  offer('scan');
}

// 交给 QualityCI：顺着红绳一份一份对过去，对得上的打勾，停在对不上的那份。
async function scan() {
  if (intro.dataset.state !== 'search' || !look.hidden) return;
  const mine = ++turn;
  intro.classList.add('busy');
  hushTalk();
  for (const name of ['change', 'flow', 'pfmea', 'control']) {
    const file = files[name];
    if (file.classList.contains('done')) continue;
    file.classList.add('reading');
    await pause(still.matches ? 0 : 340);
    if (mine !== turn) return;
    file.classList.replace('reading', 'done');
    sound.play('tick', { volume: .8, rate: 1.15 });
    await pause(still.matches ? 0 : 280);
    if (mine !== turn) return;
  }
  files.record.classList.add('reading');
  await pause(still.matches ? 0 : 700);
  if (mine !== turn) return;
  files.record.classList.remove('reading');
  await lift('record');
  if (mine !== turn) return;
  intro.classList.remove('busy');
  wrong();
}

async function inspect(name) {
  const { state } = intro.dataset;
  if (!look.hidden || !['first', 'search'].includes(state) || files[name].classList.contains('done')) return;
  if (name === 'sop' && state === 'first') { snap(); return; }
  const mine = ++turn;
  hintAt([]);
  hushTalk();
  await lift(name);
  if (mine !== turn) return;
  if (state === 'search' && name === 'record') {
    wrong();
    return;
  }
  if (name === 'sop') draw($('.edition'));
  else if (state === 'search') {
    sound.play('tick');
    $('.ok', paper).classList.add('on');
  }
  const closed = new Promise((done) => { putBack = done; });
  say(SHEET_WORDS[name][state === 'first' ? 'first' : 'then']).then(() => { if (putBack && mine === turn) offer('back'); });
  await closed;
  putBack = null;
  hushTalk();
  if (mine !== turn) return;
  await lower(name);
  if (mine !== turn) return;
  if (state === 'search') {
    if (name !== 'sop') files[name].classList.add('done');
    search(true);
    return;
  }
  files[name].classList.add('seen');
  say(WORDS.askFirst, { quick: true });
  hintAt([[9000, () => files.sop.classList.add('hint')]]);
}

async function wrong() {
  const mine = turn;
  const ring = $('.cited');
  await pause(still.matches ? 0 : 250);
  if (mine !== turn) return;
  paper.classList.add('near');
  await pause(still.matches ? 0 : 740);
  if (mine !== turn) return;
  await draw(ring);
  if (mine !== turn) return;
  sound.play('paper_up', { volume: .8, rate: 1.12 });
  $('.scrap').classList.add('on');
  await pause(still.matches ? 0 : 420);
  if (mine !== turn) return;
  await draw($('.scrap .mark'));
  if (mine !== turn) return;
  tie($('.scrap .mark'), ring);
  thread.classList.add('on');
  sound.play('clue');
  collect(1, ring);
  await say(WORDS.mismatch);
  if (mine === turn) offer('how');
}

async function propose() {
  const mine = ++turn;
  hushTalk();
  await say(WORDS.propose);
  if (mine === turn) offer('burn');
}

async function burn() {
  const mine = ++turn;
  hushTalk();
  await dismiss();
  if (mine !== turn) return;
  $('[data-ring="title"]').classList.remove('on');
  go('mend');
  intro.dataset.view = 'fixed';
  if (!(await show('mend', 'fixed'))) return;
  sign();
}

const seals = $$('.seal');

async function sign() {
  go('fixed', 'fixed');
  seals[0].classList.add('now');
  seals[0].focus({ preventScroll: true, focusVisible: false });
  await say(WORDS.sign);
}

function shake() {
  stage.classList.remove('thud');
  void stage.offsetWidth;
  stage.classList.add('thud');
}

async function press(seal) {
  if (!seal.classList.contains('now')) return;
  sound.unlock();
  seal.classList.replace('now', 'pressed');
  if (!still.matches) await pause(130);
  sound.play('stamp', { rate: seal === seals[0] ? 1 : .94 });
  shake();
  const next = seals.find((node) => !node.classList.contains('pressed'));
  if (next) {
    next.classList.add('now');
    next.focus({ preventScroll: true, focusVisible: false });
    return;
  }
  const mine = ++turn;
  await pause(620);
  if (mine !== turn) return;
  go('closed');
  hushTalk();
  $('.closing').classList.add('on');
  if (!still.matches) await pause(150);
  sound.play('stamp', { rate: .74 });
  sound.play('solved');
  shake();
  await pause(520);
  if (mine !== turn) return;
  await say(WORDS.closing);
  if (mine !== turn) return;
  offer('upload');
  $('.again').hidden = false;
}

function clear() {
  turn += 1;
  putBack = null;
  askButton.disabled = false;
  intro.classList.remove('busy');
  hintAt([]);
  hushTalk();
  heat.stop();
  sound.hush(filmSound);
  sound.endLoop('ember');
  look.hidden = true;
  look.classList.remove('open');
  for (const film of Object.values(films)) {
    film.pause();
    film.classList.remove('playing');
  }
  for (const node of $$('.on')) if (!node.matches('.heat')) node.classList.remove('on');
  for (const node of $$('.ready, .reading, .done, .seen, .solved, .hint, .found, .now, .pressed')) node.classList.remove('ready', 'reading', 'done', 'seen', 'solved', 'hint', 'found', 'now', 'pressed');
}

function again() {
  $('.again').hidden = true;
  clear();
  go('gate', 'dark');
}

$('[data-do="light"]').addEventListener('click', lightUp);
$('[data-ring="one"]').addEventListener('click', pullBack);
$('[data-do="find"]').addEventListener('click', pullBack);
for (const [name, node] of Object.entries(files)) node.addEventListener('click', () => inspect(name));
look.addEventListener('click', () => putBack?.());
$('[data-do="scan"]').addEventListener('click', scan);
$('[data-do="back"]').addEventListener('click', () => putBack?.());
$('[data-do="how"]').addEventListener('click', propose);
$('[data-do="burn"]').addEventListener('click', burn);
for (const seal of seals) seal.addEventListener('click', () => press(seal));
$('[data-do="upload"]').addEventListener('click', () => leave());
const askButton = $('[data-do="ask"]');
askButton.addEventListener('click', () => {
  askButton.disabled = true;
  ask();
});
$('.again').addEventListener('click', again);
$('.skip').addEventListener('click', () => leave());
const mute = $('.mute');
mute.setAttribute('aria-pressed', sound.isOn());
mute.addEventListener('click', () => mute.setAttribute('aria-pressed', sound.toggle()));
heat.onLevel = (level) => { $('.embers').style.opacity = 1 - level; };

let settled = 0;
function resized() {
  measure();
  clearTimeout(settled);
  // 等纸挪到位，红圈和红绳再跟过去。
  settled = setTimeout(() => {
    for (const node of $$('.ring.on, .mark.on')) node.style.setProperty('--dash', '9999px');
    if (thread.classList.contains('on')) tie($('.scrap .mark'), $('.cited'));
  }, 750);
}

/* ---------- 进来和离开 ---------- */

let leaving = null;
let leave = () => {};
let ask = () => {};

// 每次进来都从片头开始。onUpload 是“跳过”和“查我的文件”要去的地方，onAsk 是“换你出题”。
export function open({ onUpload, onAsk }) {
  close();
  leave = onUpload;
  ask = onAsk;
  leaving = new AbortController();
  const { signal } = leaving;
  intro.hidden = false;
  again();
  arrange();
  addEventListener('pointermove', point, { signal });
  addEventListener('keydown', (event) => { if (event.key === 'Escape') putBack?.(); }, { signal });
  addEventListener('resize', resized, { signal });
  tall.addEventListener('change', arrange, { signal });
  // 先让开场影片到位，再取声音、后两段影片和文件大图。
  Promise.race([once(films.opening, 'canplaythrough'), once(films.opening, 'error'), pause(5000)]).then(() => {
    if (signal.aborted) return;
    sound.load(signal);
    films.break.preload = 'auto';
    films.mend.preload = 'auto';
    for (const name of Object.keys(SHEETS)) new Image().src = asset(`papers/${name}.webp`);
  });
  $('.gate .do').focus({ preventScroll: true, focusVisible: false });
  requestAnimationFrame(function swing(now) {
    if (signal.aborted) return;
    drift(now);
    requestAnimationFrame(swing);
  });
}

// 没下完的影片会占着连接，后面的页面就要等，所以离开时把影片放掉。
export function close() {
  if (!leaving) return;
  leaving.abort();
  leaving = null;
  clear();
  sound.rest();
  for (const film of Object.values(films)) {
    film.preload = 'metadata';
    film.removeAttribute('src');
    film.load();
  }
  intro.hidden = true;
}
