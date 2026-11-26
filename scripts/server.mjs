import { startMailWorker } from '../src/server/mail.ts';

const stop = startMailWorker();
process.once('exit', stop);

if (process.argv[2] === 'dev') {
  process.env.ASTRO_TELEMETRY_DISABLED = '1';
  const { dev } = await import('astro');
  await dev({ server: { host: process.env.HOST ?? '127.0.0.1', port: Number(process.env.PORT ?? 4328) } });
} else {
  process.env.HOST ??= '0.0.0.0';
  await import('../dist/server/entry.mjs');
}
