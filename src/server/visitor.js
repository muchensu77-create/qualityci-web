import { randomBytes } from 'node:crypto';

const NAME = 'qci_sid';
const TEN_MINUTES = 10 * 60e3;
const DAY = 24 * 3600e3;

export function visitorOf(req, res) {
  const known = new RegExp(`(?:^|;\\s*)${NAME}=([a-f0-9]{32})(?:;|$)`).exec(req.headers.cookie ?? '');
  if (known) return known[1];
  const id = randomBytes(16).toString('hex');
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
  // 扣子的预览把页面嵌在别的域名下，Lax 的 cookie 在那里带不回来。
  const scope = secure ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
  res.setHeader('set-cookie', `${NAME}=${id}; Path=/; HttpOnly; Max-Age=2592000; ${scope}`);
  return id;
}

export function createLimiter(now = Date.now) {
  const calls = new Map();
  let total = 0;

  function recent(key, window) {
    const list = (calls.get(key) ?? []).filter((time) => time > now() - window);
    if (list.length) calls.set(key, list);
    else calls.delete(key);
    return list;
  }

  // 每一条限额都有余量才记一次，有一条满了就不放行。
  return function allow(limits) {
    total += 1;
    if (total % 500 === 0) for (const key of calls.keys()) recent(key, DAY);
    if (limits.some(([key, limit, window]) => recent(key, window).length >= limit)) return false;
    for (const [key] of limits) calls.set(key, [...(calls.get(key) ?? []), now()]);
    return true;
  };
}

const addressOf = (req) => req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;

export const modelLimits = (req, visitor) => [
  [`visitor ${visitor}`, 300, TEN_MINUTES], [`address ${addressOf(req)}`, 600, TEN_MINUTES],
  ['all', 1200, TEN_MINUTES], ['day', Number(process.env.QCI_DAILY_CALLS) || 2000, DAY],
];

// 智能体都从扣子的服务器发过来，按总数限。
export const agentLimits = [['agent', 600, TEN_MINUTES], ['agent day', 5000, DAY]];
