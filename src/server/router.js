import { badRequest, AppError } from './errors.js';

const MAX_BODY = 16 * 1024 * 1024;

export async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new AppError(413, 'TOO_LARGE', '文件加起来超过 12 MB，请分开传。');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    // 落到下面统一报错
  }
  throw badRequest('请求内容不是有效的 JSON。');
}

export function sendJson(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

const messagePage = (message) => `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>QualityCI</title>
<body style="margin:15vh auto;max-width:24em;padding:0 20px;font:18px/1.7 'PingFang SC','Microsoft YaHei',sans-serif;color:#123a30;background:#c2cec6"><p>${message}</p><p><a href="/" style="color:inherit">回首页</a></p></body></html>`;

export function sendError(req, res, error) {
  if (!(error instanceof AppError)) console.error(error);
  if (res.headersSent) {
    res.end();
    return;
  }
  const known = error instanceof AppError ? error : new AppError(500, 'INTERNAL', '服务出错了，请再试一次。');
  // 报告链接是直接在浏览器里打开的，出错时给人看的页面。
  if (req.method === 'GET' && req.headers.accept?.includes('text/html')) {
    res.writeHead(known.status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(messagePage(known.message));
    return;
  }
  sendJson(res, known.status, { error: { code: known.code, message: known.message } });
}

export function createRouter() {
  const routes = [];
  return {
    on(method, path, handler) {
      const pattern = new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`);
      routes.push({ method, pattern, handler });
    },
    match(method, pathname) {
      for (const route of routes) {
        const found = route.method === method && route.pattern.exec(pathname);
        if (found) return { handler: route.handler, params: { ...found.groups } };
      }
      return null;
    },
  };
}
