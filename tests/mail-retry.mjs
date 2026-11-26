import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { request } from 'playwright';
import pg from 'pg';

const origin = process.env.APP_ORIGIN ?? 'http://localhost:4328';
const mailpit = process.env.MAILPIT_URL ?? 'http://127.0.0.1:18025';
const tag = Date.now().toString(36);
const email = `retry+${tag}@practico.test`;
const password = 'Local-participant-123';
const db = new pg.Pool({ connectionString:process.env.DATABASE_URL });
const admin = await request.newContext({ baseURL:origin });
const student = await request.newContext({ baseURL:origin });
let server;
let originalChaos;

async function until(read, message, timeout = 25_000) {
  const deadline = Date.now()+timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error(message);
}

async function healthy() {
  try { return (await fetch(`${origin}/api/health`)).ok; }
  catch { return false; }
}

async function startServer() {
  server = spawn(process.execPath,['scripts/server.mjs'],{ stdio:['ignore','inherit','inherit'] });
  await until(async () => {
    assert.equal(server.exitCode,null,'SSR exited during startup');
    return healthy();
  },'Run npm run build and apply local migrations before the retry test.',10_000);
}

async function stopServer() {
  if (!server || server.exitCode !== null || server.signalCode) return;
  const exited = once(server,'exit');
  server.kill('SIGTERM');
  await exited;
}

async function post(context, path, form, expected = 303) {
  const response = await context.post(path,{ form,headers:{ origin },maxRedirects:0 });
  assert.equal(response.status(),expected,`POST ${path} failed`);
  return response.headers().location?.split('?')[0];
}

async function setChaos(value) {
  const response = await fetch(`${mailpit}/api/v1/chaos`,{
    method:'PUT',headers:{ 'content-type':'application/json' },body:JSON.stringify(value),
  });
  assert.ok(response.ok,'Mailpit requires Chaos to be enabled');
  return response.json();
}

async function inbox() {
  const response = await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`);
  assert.ok(response.ok);
  return (await response.json()).messages ?? [];
}

async function enable(groupPath, courseId) {
  await post(admin,groupPath,{ action:'assign',course_id:courseId });
  const groupId = groupPath.split('/').at(-1);
  const { rows: [item] } = await db.query(
    'SELECT id FROM course_assignments WHERE group_id=$1 AND course_id=$2', [groupId,courseId],
  );
  await post(admin,groupPath,{ action:'activate',assignment_id:item.id });
  return item.id;
}

try {
  for (const endpoint of [origin,mailpit]) {
    assert.ok(['localhost','127.0.0.1','[::1]'].includes(new URL(endpoint).hostname),'Use local test services');
  }
  assert.equal(await healthy(),false,'Stop the local LMS before the retry test so it owns the worker');
  const chaos = await fetch(`${mailpit}/api/v1/chaos`);
  assert.ok(chaos.ok,'Run Mailpit with --enable-chaos');
  originalChaos = await chaos.json();
  await setChaos({});

  await startServer();
  await post(admin,'/login',{
    email:process.env.ADMIN_EMAIL ?? 'admin@practico.test', password:process.env.ADMIN_PASSWORD ?? 'Local-practico-123',
  });
  const groupA = await post(admin,'/admin/groups',{ name:`Проверка SMTP ${tag}`,timezone:'UTC' });
  const groupB = await post(admin,'/admin/groups',{ name:`Повтор SMTP ${tag}`,timezone:'UTC' });
  const course = await post(admin,'/admin/courses',{ title:'Локальная проверка SMTP' });
  const courseId = course.split('/').at(-1);
  await post(admin,`${course}/lessons/new`,{ action:'publish',title:'Тестовый урок',notes_format:'markdown',notes:'## Материал' });
  await post(admin,course,{});
  await enable(groupA,courseId);
  await post(admin,groupA,{ action:'add',name:'Тестовый участник',email });
  const initialMail = await until(async () => (await inbox())[0],'Initial invitation did not reach Mailpit');
  const message = await (await fetch(`${mailpit}/api/v1/message/${initialMail.ID}`)).json();
  const token = message.Text.match(/\/invite\?token=([a-zA-Z0-9_-]{43})/)?.[1];
  assert.ok(token);
  await post(student,'/invite',{ token,password });

  const assignmentB = await enable(groupB,courseId);
  const output = await setChaos({ Sender:{ ErrorCode:451,Probability:100 } });
  assert.equal(output.Sender.Probability,100);
  await post(admin,groupB,{ action:'add',name:'Тестовый участник',email });
  const job = async status => {
    const { rows: [row] } = await db.query(
      `SELECT id,status,attempts,error_code,due_at,sent_at FROM email_outbox
       WHERE assignment_id=$1 AND kind='course'`, [assignmentB],
    );
    return row?.status === status ? row : false;
  };
  const failed = await until(() => job('failed'),'SMTP 451 did not record an outbox failure');
  assert.equal(failed.attempts,1);
  assert.equal(failed.error_code,'SMTP_451');
  assert.ok(failed.due_at > new Date());
  assert.equal((await inbox()).length,1);
  assert.equal((await student.get(`/courses/${assignmentB}`)).status(),200);
  const failedGroup = await (await admin.get(groupB)).text();
  assert.match(failedGroup,/Ошибка отправки/);
  assert.match(failedGroup,/Следующая попытка отправки/);
  console.log('PASS SMTP 451: access is usable, outbox job is marked failed, retry is scheduled and visible');

  await stopServer();
  assert.equal((await job('failed')).id,failed.id);
  await setChaos({});
  await startServer();
  const sent = await until(() => job('sent'),'Retry did not reach Mailpit after restarting the SSR server');
  assert.equal(sent.id,failed.id);
  assert.equal(sent.attempts,2);
  assert.equal(sent.error_code,null);
  assert.ok(sent.sent_at);
  const mails = await inbox();
  assert.equal(mails.length,2);
  const delivered = mails.filter(mail => mail.Subject === 'Вам открыт курс Practico');
  assert.equal(delivered.length,1);
  const deliveredMessage = await (await fetch(`${mailpit}/api/v1/message/${delivered[0].ID}`)).json();
  assert.match(deliveredMessage.Text,new RegExp(`/courses/${assignmentB}`));
  assert.equal(delivered[0].MessageID.replace(/[<>]/g,''),`${sent.id}@${new URL(origin).hostname}`);
  assert.match(await (await admin.get(groupB)).text(),/Передано почтовому серверу/);
  console.log('PASS retry after restart: same job and Message-ID, exactly one course notification captured by Mailpit');
} finally {
  try {
    await stopServer();
    if (originalChaos) await setChaos(originalChaos);
  } finally {
    await Promise.all([admin.dispose(),student.dispose(),db.end()]);
  }
}
