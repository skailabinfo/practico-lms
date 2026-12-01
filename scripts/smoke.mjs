import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const loopback=host=>['127.0.0.1','localhost','[::1]'].includes(host);
const source=new URL(process.env.DATABASE_URL);
const mailbox=new URL(process.env.MAILPIT_URL || 'http://127.0.0.1:18025');
assert.ok(loopback(source.hostname) && loopback(mailbox.hostname) && loopback(process.env.SMTP_HOST),'Use local PostgreSQL and a dedicated local Mailpit.');
assert.ok(['postgres:','postgresql:'].includes(source.protocol) && mailbox.protocol==='http:');
assert.ok((await fetch(new URL('/api/v1/chaos',mailbox))).ok,'Start a dedicated Mailpit with Chaos enabled for SMTP retry checks.');
const manifest=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
const suites=Object.entries(manifest.scripts).filter(([name])=>name.startsWith('test:')).map(([name,script])=>{
  const match=/^node --env-file-if-exists=\.env (tests\/[\w-]+\.mjs)$/u.exec(script);
  assert.ok(match,'Unsupported smoke command '+name);
  return {name,file:match[1]};
});
const args=process.argv.slice(2);
for (const name of args) assert.ok(suites.some(s=>s.name===name),'Unknown suite '+name);
const selected=suites.filter(s=>!args.length || args.includes(s.name));
const socket=createServer();
socket.listen(0,'127.0.0.1');
await once(socket,'listening');
const port=socket.address().port;
await new Promise(resolve=>socket.close(resolve));
const testDb='practico_smoke_'+randomUUID().replaceAll('-','');
const database=new URL(source);
database.pathname='/'+testDb;
const env={...process.env,DATABASE_URL:database.href,PORT:String(port),HOST:'127.0.0.1',APP_ORIGIN:'http://localhost:'+port,
  ADMIN_EMAIL:'smoke-admin@practico.test',ADMIN_PASSWORD:randomBytes(24).toString('base64url'),
  BETTER_AUTH_SECRET:randomBytes(40).toString('hex'),MAIL_PAYLOAD_SECRET:randomBytes(40).toString('hex'),
  MAIL_FROM:'Practico Smoke <smoke@practico.test>',SMTP_SECURE:'false',SMTP_REQUIRE_TLS:'false',MAILPIT_URL:mailbox.origin};
delete env.SMTP_USER;
delete env.SMTP_PASSWORD;
delete env.SMTP_PASS;

async function run(file) {
  const processChild=spawn(process.execPath,[file],{stdio:'inherit',env});
  const [exit,signal]=await once(processChild,'exit');
  assert.equal(exit,0,file+' exited '+(signal || exit));
}
const admin=new pg.Client({connectionString:source.href,connectionTimeoutMillis:5000});
let created=false,server;
async function stop() {
  if (!server || server.exitCode!==null || server.signalCode) return;
  const exited=once(server,'exit');
  server.kill('SIGTERM');
  const force=setTimeout(()=>server.kill('SIGKILL'),6000);
  try {await exited;} finally {clearTimeout(force);}
}
try {
  await admin.connect();
  await admin.query('CREATE DATABASE '+testDb);
  created=true;
  await run('scripts/migrate.ts');
  await run('scripts/create-admin.ts');
  if (selected.some(s=>s.name!=='test:mail-retry')) {
    server=spawn(process.execPath,['scripts/server.mjs'],{stdio:'inherit',env});
    let ready=false;
    for (let i=0;i<80;i++) {
      assert.ok(server.exitCode===null && !server.signalCode,'LMS stopped before becoming ready.');
      try {ready=(await fetch(env.APP_ORIGIN+'/api/health')).ok;} catch { /* still starting */ }
      if (ready) break;
      await delay(250);
    }
    assert.ok(ready,'Build the LMS before running smoke.');
  }
  for (const s of selected.filter(s=>s.name!=='test:mail-retry')) {
    console.log('\n[smoke] '+s.name);
    await run(s.file);
  }
  await stop();
  for (const s of selected.filter(s=>s.name==='test:mail-retry')) {
    console.log('\n[smoke] '+s.name);
    await run(s.file);
  }
  console.log('\n[smoke] Passed '+selected.length+' suites.');
} finally {
  try {
    await stop();
    if (created) await admin.query('DROP DATABASE '+testDb+' WITH (FORCE)');
  } finally {await admin.end();}
}
