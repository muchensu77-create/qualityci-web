import { asset } from './media.js';

// 一直循环、要接得上头尾的用 wav，其余用 mp3。
const FILES = [
  'lamp.mp3', 'opening.mp3', 'break.mp3', 'mend.mp3', 'circle.mp3', 'tick.mp3', 'paper_up.mp3', 'paper_down.mp3', 'clue.mp3', 'solved.mp3', 'stamp.mp3',
  'ember.wav', 'room.wav', 'write.wav',
];

// 声音：文件先解好码，第一次点击时才开声（浏览器规定要先有点击）。
export const sound = (() => {
  const LOUD = { room: 1, ember: 1, write: 1.7 };
  const clips = {};
  const loops = {};
  let context;
  let output;
  let on = true;
  let resting = false;
  try { on = localStorage.getItem('qci-sound') !== 'off'; } catch { /* 存不了就每次都开着 */ }

  const decoder = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 1, 48000);

  // 声音文件有一兆多，等开场影片到位了再去取。离开首屏时没取完的就不取了，下次进来接着取。
  function load(signal) {
    return Promise.allSettled(FILES.map(async (file) => {
      const [name] = file.split('.');
      if (clips[name]) return;
      const answer = await fetch(asset(`sound/${file}`), { signal });
      if (answer.ok) clips[name] = await decoder.decodeAudioData(await answer.arrayBuffer());
    }));
  }

  function unlock() {
    resting = false;
    if (!context) {
      context = new AudioContext();
      output = context.createGain();
      output.gain.value = on ? 1 : 0;
      const limit = context.createDynamicsCompressor();
      Object.assign(limit.threshold, { value: -6 });
      Object.assign(limit.ratio, { value: 8 });
      output.connect(limit).connect(context.destination);
    }
    return context.resume();
  }

  function source(name, volume, rate = 1) {
    const node = context.createBufferSource();
    const gain = context.createGain();
    node.buffer = clips[name];
    node.playbackRate.value = rate;
    gain.gain.value = volume;
    node.connect(gain).connect(output);
    return { node, gain: gain.gain };
  }

  function play(name, { at = 0, stop, volume = 1, rate } = {}) {
    if (!context || resting || document.hidden || !clips[name]) return null;
    const made = source(name, volume, rate);
    made.node.start(0, Math.max(0, at));
    if (stop) hush(made, .05, stop - at - .06);
    return made;
  }

  // 中途切走时把正在响的长音收掉，不留半截。
  function hush(made, seconds = .15, after = 0) {
    if (!made) return;
    made.gain.setTargetAtTime(0, context.currentTime + after, seconds / 3);
    made.node.stop(context.currentTime + after + seconds * 2);
  }

  function loop(name, seconds = 1) {
    if (!context || resting || !clips[name] || loops[name]) return;
    const made = source(name, 0);
    made.node.loop = true;
    made.gain.setTargetAtTime(LOUD[name] ?? 1, context.currentTime, seconds / 3);
    // 写字声每次从不同的地方开始，免得每句听着一样。
    made.node.start(0, name === 'write' ? Math.random() * clips[name].duration : 0);
    loops[name] = made;
  }

  function endLoop(name, seconds = .4) {
    hush(loops[name], seconds);
    delete loops[name];
  }

  // 离开首屏：循环的声音收掉，声卡也歇着。
  function rest() {
    for (const name of Object.keys(loops)) endLoop(name, .2);
    resting = true;
    setTimeout(() => { if (resting) context?.suspend(); }, 600);
  }

  // 笔尖在纸上写字：字在出，声音就在响。
  const write = () => loop('write', .05);
  const lift = () => endLoop('write', .1);

  function toggle() {
    on = !on;
    try { localStorage.setItem('qci-sound', on ? 'on' : 'off'); } catch { /* 同上 */ }
    unlock();
    output.gain.setTargetAtTime(on ? 1 : 0, context.currentTime, .03);
    return on;
  }

  document.addEventListener('visibilitychange', () => {
    if (context && !resting) document.hidden ? context.suspend() : context.resume();
  });

  return { unlock, play, hush, loop, endLoop, rest, write, lift, toggle, load, isOn: () => on, state: () => ({ clips: Object.keys(clips), loops: Object.keys(loops), context: context?.state }) };
})();
