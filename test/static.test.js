import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { asset } from '../public/js/intro/media.js';
import { createStatic } from '../src/server/static.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const FILM = asset('wide_opening.mp4');
const FOLDER = asset('');
const film = readFileSync(PUBLIC + FILM);
const LASTING = 'public, max-age=31536000, immutable';

let origin;
let server;
before(async () => {
  const serve = createStatic([{ prefix: '/', directory: PUBLIC }]);
  server = createServer(async (req, res) => { if (!await serve(req, res, req.url)) res.writeHead(404).end(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); server.closeAllConnections(); });

const ask = (path, headers = {}, method = 'GET') => fetch(origin + path, { headers, method });

test('影片、声音、通知单按各自的类型给，浏览器一直存着', async () => {
  for (const [path, type] of [[FILM, 'video/mp4'], [asset('sound/lamp.mp3'), 'audio/mpeg'], [asset('sound/room.wav'), 'audio/wav'], [asset('notice.pdf'), 'application/pdf'], [asset('wide_dark.webp'), 'image/webp']]) {
    const answer = await ask(path, {}, 'HEAD');
    assert.deepEqual([answer.status, answer.headers.get('content-type'), answer.headers.get('cache-control'), answer.headers.get('accept-ranges')], [200, type, LASTING, 'bytes'], path);
    assert.equal(Number(answer.headers.get('content-length')), statSync(PUBLIC + path).size, path);
  }
  assert.equal((await ask('/index.html')).headers.get('cache-control'), 'no-cache');
  assert.equal((await ask('/js/intro/main.js')).headers.get('cache-control'), 'no-cache');
});

test('影片能一段一段地要', async () => {
  const size = film.length;
  for (const [range, from, to] of [['bytes=0-1', 0, 1], ['bytes=0-', 0, size - 1], ['bytes=1000-1999', 1000, 1999], ['bytes=-500', size - 500, size - 1], [`bytes=${size - 10}-${size + 99}`, size - 10, size - 1]]) {
    const answer = await ask(FILM, { range });
    assert.deepEqual([answer.status, answer.headers.get('content-range')], [206, `bytes ${from}-${to}/${size}`], range);
    assert.ok(Buffer.from(await answer.arrayBuffer()).equals(film.subarray(from, to + 1)), range);
  }
});

test('要的段超出文件就回 416，写法认不得或文件换过就给整个文件', async () => {
  const outside = await ask(FILM, { range: `bytes=${film.length}-` });
  assert.deepEqual([outside.status, outside.headers.get('content-range')], [416, `bytes */${film.length}`]);
  for (const headers of [{ range: 'bytes=0-1,5-9' }, { range: 'bytes=9-3' }, { range: 'bytes=0-1', 'if-range': '"old"' }]) {
    const answer = await ask(FILM, headers);
    assert.deepEqual([answer.status, (await answer.arrayBuffer()).byteLength], [200, film.length], JSON.stringify(headers));
  }
  const { headers } = await ask(FILM, {}, 'HEAD');
  assert.equal((await ask(FILM, { range: 'bytes=0-1', 'if-range': headers.get('etag') })).status, 206);
  assert.equal((await ask(FILM, { 'if-none-match': headers.get('etag') })).status, 304);
});

const read = (path) => readFileSync(`${PUBLIC}${path}`, 'utf8');

test('首屏用到的素材都在，没有多放的', () => {
  const named = [read('/index.html'), read('/css/intro.css')].flatMap((text) => [...text.matchAll(/(\/media\/v\d+\/)([\w./]+)/g)]);
  assert.deepEqual([...new Set(named.map(([, folder]) => folder))], [FOLDER], '页面、样式和脚本用的是同一个版本目录');
  const used = new Set(named.map(([, , path]) => path));
  for (const size of ['wide', 'tall']) for (const name of ['opening', 'break', 'mend']) used.add(`${size}_${name}.mp4`);
  for (const name of ['change', 'flow', 'pfmea', 'control', 'record', 'sop']) used.add(`papers/${name}.webp`);
  for (const [, name] of read('/js/intro/sound.js').matchAll(/'(\w+\.(?:mp3|wav))'/g)) used.add(`sound/${name}`);
  const folder = PUBLIC + FOLDER;
  assert.deepEqual(readdirSync(`${PUBLIC}/media`).filter((name) => !name.startsWith('.')), [FOLDER.split('/')[2]], '旧版本的素材要删掉');
  const stored = readdirSync(folder, { recursive: true }).filter((name) => !name.endsWith('.DS_Store') && statSync(`${folder}/${name}`).isFile());
  assert.deepEqual(stored.sort(), [...used].sort());
});

test('首屏的内容只写在模板里，直达别的页面时不会去取', () => {
  const [, inside] = /<template id="intro-template">([\s\S]*?)<\/template>/.exec(read('/index.html'));
  assert.match(inside, /哪份文件没跟着改？/);
  assert.ok(!read('/index.html').replace(inside, '').includes('/media/'));
  assert.ok(!/^import .*intro/m.test(read('/js/main.js')));
});
