import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { createDoubao } from './llm/client.js';
import { openStore } from './store/index.js';

const root = new URL('../../', import.meta.url);
const port = Number(process.env.DEPLOY_RUN_PORT || process.env.PORT || 5000);

const store = await openStore({ directory: fileURLToPath(new URL('.data', root)) });
const glossary = JSON.parse(await readFile(new URL('data/terms.json', root), 'utf8'));
const server = createApp({ store, llm: createDoubao(), glossary });

server.listen(port, '0.0.0.0', () => console.log(`QualityCI 已启动，端口 ${port}，存储 ${store.kind}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(async () => {
      await store.close();
      process.exit(0);
    });
    server.closeAllConnections();
  });
}
