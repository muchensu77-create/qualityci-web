import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
export const DIST = new URL('dist/', root);
const STAMP = new URL('stamp', DIST);

// 页面源文件的指纹。源文件改过而没重新构建时，旧的合并文件就不用。
export function fingerprint() {
  const hash = createHash('sha256');
  for (const folder of ['public/', 'src/core/']) {
    const base = new URL(folder, root);
    const names = readdirSync(base, { recursive: true, withFileTypes: true }).filter((item) => item.isFile())
      .map((item) => `${item.parentPath ?? item.path}/${item.name}`).filter((name) => /\.(?:js|css|html)$/.test(name)).sort();
    for (const name of names) hash.update(name.slice(fileURLToPath(root).length)).update(readFileSync(name));
  }
  return hash.digest('hex');
}

// 合并好的页面目录；没构建过或者旧了就返回空，直接用源文件。
export function builtPages() {
  return existsSync(STAMP) && readFileSync(STAMP, 'utf8') === fingerprint() ? fileURLToPath(DIST).replace(/[\\/]$/, '') : null;
}
