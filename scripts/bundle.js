import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIST, fingerprint } from '../src/server/built.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const STYLES = /[ \t]*<link rel="stylesheet" href="([^"]+)">\n/g;
const ENTRY = /<script type="module" src="([^"]+)"><\/script>/;

// 页面里 /core/ 开头的模块在 src/core；样式里的字体和图片照原路径取。
const paths = {
  name: 'paths',
  setup(build) {
    build.onResolve({ filter: /^\/core\// }, ({ path }) => ({ path: join(root, 'src', path) }));
    build.onResolve({ filter: /^\// }, ({ path, kind }) => (kind === 'url-token' ? { path, external: true } : undefined));
  },
};

// 把页面的脚本和样式各合成一个文件，文件名带内容指纹，可以长期缓存。
export async function bundle() {
  const esbuild = await import('esbuild').catch(() => null);
  if (!esbuild) return '没装 esbuild，页面直接用源文件';
  const html = readFileSync(join(root, 'public/index.html'), 'utf8');
  const outdir = fileURLToPath(new URL('assets/', DIST));
  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(outdir, { recursive: true });
  const common = { bundle: true, minify: true, charset: 'utf8', metafile: true, outdir, plugins: [paths], logLevel: 'error', absWorkingDir: root };

  const styles = [...html.matchAll(STYLES)].map(([, path]) => path);
  const css = await esbuild.build({
    ...common, entryNames: 'style-[hash]',
    stdin: { contents: styles.map((path) => `@import "./public${path}";`).join('\n'), loader: 'css', resolveDir: root },
  });
  const [, entry] = ENTRY.exec(html);
  const js = await esbuild.build({
    ...common, entryPoints: [join(root, 'public', entry)], format: 'esm', splitting: true, target: 'es2022', entryNames: 'app-[hash]', chunkNames: 'part-[hash]',
  });

  const url = (path) => `/assets/${basename(path)}`;
  const [style] = Object.keys(css.metafile.outputs);
  const [script, { imports }] = Object.entries(js.metafile.outputs).find(([, output]) => output.entryPoint);
  const preloads = imports.filter((item) => item.kind === 'import-statement').map((item) => `  <link rel="modulepreload" href="${url(item.path)}">\n`).join('');
  const page = html.replace(STYLES, '').replace('</head>', `  <link rel="stylesheet" href="${url(style)}">\n${preloads}</head>`)
    .replace(ENTRY, `<script type="module" src="${url(script)}"></script>`);
  writeFileSync(new URL('index.html', DIST), page);
  writeFileSync(new URL('stamp', DIST), fingerprint());
  const size = [css, js].flatMap((result) => Object.values(result.metafile.outputs)).reduce((sum, { bytes }) => sum + bytes, 0);
  return `页面合成 ${Object.keys(js.metafile.outputs).length + 1} 个文件，${Math.round(size / 1024)} KB`;
}
