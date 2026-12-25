import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { pipeline } from 'node:stream';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.csv': 'text/csv; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.pdf': 'application/pdf',
};

// 内容变了地址就跟着变的文件，让浏览器一直存着：合成的脚本和样式带指纹，字体不改，首屏素材放在 /media/v5/ 这样的版本目录里。
const LASTING = /-[A-Z0-9]{8}\.(?:js|css)$|\.woff2$|^\/media\/v\d+\//;

// 只认一段的 Range。苹果的浏览器放影片时一段一段地要，服务器不支持就放不出来。
function readRange(header, size) {
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(header ?? '') ?? [];
  if (!from && !to) return null;
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  if (from && to && Number(to) < start) return null;
  return start < size && (from || Number(to)) ? { start, end } : 'outside';
}

async function findFile(mounts, pathname) {
  for (const { prefix, directory } of mounts.filter((mount) => pathname.startsWith(mount.prefix))) {
    const path = normalize(join(directory, pathname.slice(prefix.length) || 'index.html'));
    if (!path.startsWith(directory + sep) || !TYPES[extname(path)]) continue;
    const info = await stat(path).catch(() => null);
    if (info?.isFile()) return { path, info };
  }
  return null;
}

export function createStatic(mounts) {
  return async function serve(req, res, pathname) {
    let wanted;
    try {
      wanted = decodeURIComponent(pathname);
    } catch {
      return false;
    }
    const file = await findFile(mounts, wanted);
    if (!file) return false;
    const { path, info } = file;

    const tag = `"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
    const headers = {
      'content-type': TYPES[extname(path)], etag: tag,
      'cache-control': LASTING.test(wanted) ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes',
    };
    if (req.headers['if-none-match'] === tag) {
      res.writeHead(304, headers).end();
      return true;
    }
    // 分段要到一半文件换过了（If-Range 对不上），就从头给整个文件。
    const same = !req.headers['if-range'] || req.headers['if-range'] === tag;
    const range = req.method === 'GET' && same ? readRange(req.headers.range, info.size) : null;
    if (range === 'outside') {
      res.writeHead(416, { ...headers, 'cache-control': 'no-store', 'content-range': `bytes */${info.size}`, 'content-length': 0 }).end();
      return true;
    }
    const { start, end } = range ?? { start: 0, end: info.size - 1 };
    res.writeHead(range ? 206 : 200, { ...headers, 'content-length': end - start + 1, ...(range && { 'content-range': `bytes ${start}-${end}/${info.size}` }) });
    if (req.method === 'HEAD' || res.destroyed || !info.size) res.end();
    else pipeline(createReadStream(path, { start, end }), res, () => {});
    return true;
  };
}
