import { setTimeout as sleep } from 'node:timers/promises';
import { connectPg } from './pg.js';
import { createFileStore } from './file.js';

const WAITS = [500, 1500, 4000];
const RECONNECT = 30000;

const ON_COZE = ['COZE_WORKLOAD_IDENTITY_API_KEY', 'COZE_API_TOKEN', 'COZE_PROJECT_ENV'];
const ASK_TIMEOUT = 15000;

// 扣子平台不一定把连接串放进环境变量，没有时让 SDK 去要；没开通数据库会报错，照常用本机文件。
export async function findDatabaseUrl(env, loadSdk = () => import('coze-coding-dev-sdk')) {
  // 有的启动脚本会把日志一起拼进变量，只取连接串那一段。
  const given = /postgres(?:ql)?:\/\/\S+/.exec(env.PGDATABASE_URL ?? '')?.[0];
  if (given) return given;
  if (!ON_COZE.some((name) => env[name])) return null;
  const limit = new AbortController();
  try {
    const { getOrEnsureDatabaseUrl } = await loadSdk();
    const expired = sleep(ASK_TIMEOUT, null, { signal: limit.signal }).catch(() => null);
    return await Promise.race([getOrEnsureDatabaseUrl(), expired]) || null;
  } catch (error) {
    console.error(`没拿到数据库地址：${error.message.split('\n')[0]}`);
    return null;
  } finally {
    limit.abort();
  }
}

async function connectWithRetry(url, connect, waits) {
  for (const wait of [...waits, null]) {
    try {
      return await connect(url);
    } catch (error) {
      console.error(`数据库连不上：${error.message}`);
      if (wait !== null) await sleep(wait);
    }
  }
  return null;
}

// 数据库一时连不上也先把页面开起来，后台接着连，连上就换过去。
function createSwitchingStore(fallback, reconnect, interval) {
  let active = fallback;
  let trying = false;
  const timer = setInterval(async () => {
    if (trying) return;
    trying = true;
    const store = await reconnect().catch(() => null);
    trying = false;
    if (!store) return;
    active = store;
    clearInterval(timer);
    console.log('数据库连上了，记录改存数据库');
  }, interval);
  timer.unref();
  return new Proxy({}, {
    get: (_, name) => {
      if (name === 'then') return undefined;
      if (name === 'close') return () => { clearInterval(timer); return active.close(); };
      return active[name];
    },
  });
}

export async function openStore({ env = process.env, directory, connect = connectPg, loadSdk, waits = WAITS, interval = RECONNECT }) {
  const url = await findDatabaseUrl(env, loadSdk);
  if (!url) return createFileStore(directory);
  const store = await connectWithRetry(url, connect, waits);
  if (store) return store;
  console.error('先把记录存在本机文件里，后台继续连数据库');
  return createSwitchingStore(await createFileStore(directory), () => connect(url), interval);
}
