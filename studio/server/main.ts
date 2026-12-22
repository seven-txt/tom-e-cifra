/** npm start — sobe a API e um worker. Configuração por variável de ambiente (ver README). */
import { fork, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseSnapshot } from '../core/snapshot.ts';
import { createApi } from './api.ts';
import { createIdentifier, providersFromEnv } from './identify.ts';
import { Store } from './store.ts';

const { env } = process, port = Number(env.PORT ?? 8787), host = env.HOST ?? '127.0.0.1', dir = env.DATA_DIR ?? './data';
if (host !== '127.0.0.1' && host !== 'localhost' && !env.API_TOKEN) { console.error('Defina API_TOKEN antes de abrir o servidor para a rede.'); process.exit(1); }

const seedFile = env.SEED_FILE ?? fileURLToPath(new URL('../data/seed.json', import.meta.url));      // SEED_FILE= (vazio) desliga
const store = new Store(dir), providers = providersFromEnv(env);
if (seedFile) { const n = store.seed(parseSnapshot(JSON.parse(readFileSync(seedFile, 'utf8'))).songs); if (n) console.log(`banco vazio: ${n} músicas do seed`); }
const api = createApi({ store, token: env.API_TOKEN, origins: env.ALLOWED_ORIGINS?.split(','), identify: createIdentifier(providers, store, { dailyBudget: Number(env.IDENTIFY_DAILY_BUDGET ?? 200) }) });
let worker: ChildProcess | null = null, closing = false, wait = 500;
const hire = (): void => {
  worker = fork(fileURLToPath(new URL('./worker.ts', import.meta.url)), { env: { ...env, DATA_DIR: dir } });
  const born = Date.now();
  worker.on('exit', () => { if (closing) return; wait = Date.now() - born > 60_000 ? 500 : Math.min(30_000, wait * 2); setTimeout(hire, wait); });      // cai, volta, mas sem ficar em laço
};
hire();
const sweep = setInterval(() => store.purge(24 * 3600_000), 3600_000);
api.listen(port, host, () => console.log(`studio em http://${host}:${port} · identificação: ${providers.map(p => p.name).join(' → ') || 'desligada (sem chave)'}`));
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => { 
  if (closing) return;
  closing = true; clearInterval(sweep);
  const gone = new Promise<void>(ok => { if (!worker || worker.exitCode !== null) ok(); else worker.once('exit', () => ok()); });
  worker?.kill('SIGTERM');                                             // o worker devolve o trabalho à fila antes de sair
  api.close(); api.closeIdleConnections();
  // espera a identificação em curso (até 6 s por serviço) para gravar o resultado que já foi pago
  setTimeout(() => api.closeAllConnections(), 13_000).unref();
  void Promise.all([gone, new Promise<void>(ok => api.once('close', () => ok()))]).then(() => { store.close(); process.exit(0); });
});
