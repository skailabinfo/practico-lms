import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { activateAssignment, revokeMember } from '../src/server/admin.ts';
import { passwordHash, setCredential } from '../src/server/auth.ts';
import { db, transaction } from '../src/server/db.ts';
import { lessonForm, writeLesson } from '../src/server/lesson-editor.ts';

const origin=process.env.APP_ORIGIN;
const mailpit=process.env.MAILPIT_URL ?? 'http://127.0.0.1:18025';
for (const value of [origin,mailpit,process.env.DATABASE_URL]) {
  assert.ok(['localhost','127.0.0.1'].includes(new URL(value).hostname));
}
const endpoint=origin+'/api/v1/enrollments';
const settings='/admin/api-keys';
const [groupId,pendingGroup,courseId,assignmentId,pendingAssignment,editorId]=Array.from({length:6},()=>randomUUID());
const tag=randomUUID().slice(0,8);
const studentEmail='paid+'+tag+'@practico.test';
const editorEmail='editor+'+tag+'@practico.test';
const password=randomUUID();
const groupName='Поток '+tag;
const courseName='Курс практики '+tag;
const setup={orderId:'checkout:'+tag,name:'Анна Тестова',email:studentEmail};
const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
const [admin,editor,student]=await Promise.all(Array.from({length:3},()=>browser.newPage({baseURL:origin,viewport:{width:1280,height:920}})));
for (const page of [admin,editor,student]) page.setDefaultTimeout(10000);
const send=(secret,data,headers={})=>fetch(endpoint,{
  method:'POST',headers:{'content-type':'application/json',...(secret ? {authorization:'Bearer '+secret} : {}),...headers},body:JSON.stringify(data),
});
async function login(page,email,secret,destination) {
  await page.goto('/login');
  await page.getByLabel('Email',{exact:true}).fill(email);
  await page.getByLabel('Пароль',{exact:true}).fill(secret);
  await Promise.all([page.waitForURL('**'+destination),page.getByRole('button',{name:'Войти',exact:true}).click()]);
}
async function issuedKey(name,group,limit) {
  await admin.getByLabel('Название ключа',{exact:true}).fill(name);
  await admin.getByLabel('Группа для зачисления').selectOption(group);
  await admin.getByLabel('Консультаций при зачислении').fill(String(limit));
  const requestId=await admin.locator('[name=request_id]').inputValue();
  await admin.getByRole('button',{name:'Выпустить ключ'}).click();
  const field=admin.getByLabel('Новый API-ключ');
  await field.waitFor();
  const secret=await field.inputValue();
  assert.ok(/^plms_[\w-]{43}$/.test(secret),'The generated secret uses the configured format');
  return {secret,requestId};
}
async function invitationLink() {
  for (let attempt=0;attempt<45;attempt++) {
    const messages=await (await fetch(mailpit+'/api/v1/search?query='+encodeURIComponent('to:'+studentEmail))).json();
    const id=messages.messages[0]?.ID;
    if (id) {
      const mail=await (await fetch(mailpit+'/api/v1/message/'+id)).json();
      const url=mail.Text.match(/https?:\/\/[^\s]+\/invite\?token=[\w-]+/)?.[0];
      assert.ok(url,'LMS invitation should contain the activation link');
      return url;
    }
    await delay(450);
  }
  throw new Error('Invitation not received in Mailpit');
}
async function screenshot(page,name) {
  if (!process.env.DEMO_DIR) return;
  await mkdir(process.env.DEMO_DIR,{recursive:true});
  await page.locator('html').evaluate(el=>el.ownerDocument.fonts.ready.then(()=>true));
  await page.screenshot({path:join(process.env.DEMO_DIR,name+'.png'),animations:'disabled'});
}
try {
  const hashed=await passwordHash(password);
  await transaction(async client=>{
    await client.query(`INSERT INTO "user"(id,name,email,role,"emailVerified",activated_at) VALUES ($1,'Редактор',$2,'editor',true,now())`,[editorId,editorEmail]);
    await setCredential(client,editorId,hashed);
    await client.query("INSERT INTO groups(id,name,timezone) VALUES ($1,$2,'Europe/Moscow'),($3,$4,'Europe/Moscow')",[groupId,groupName,pendingGroup,'Следующий поток '+tag]);
    await client.query("INSERT INTO courses(id,title,status) VALUES ($1,$2,'published')",[courseId,courseName]);
    await client.query("INSERT INTO course_assignments(id,course_id,group_id,status) VALUES ($1,$2,$3,'active'),($4,$2,$5,'draft')",[assignmentId,courseId,groupId,pendingAssignment,pendingGroup]);
  });
  await writeLesson(courseId,null,lessonForm({title:'Первый урок',notes:'Материал',video:'',notesFormat:'markdown',quiz:[]},''),true);
  const unavailable=await send(null,setup);
  assert.equal(unavailable.status,401);
  assert.equal(unavailable.headers.get('www-authenticate'),'Bearer');
  assert.equal((await unavailable.json()).error.code,'invalid_api_key');
  assert.equal((await fetch(endpoint)).status,405);
  const protectedForm=await student.request.get(settings,{maxRedirects:0});
  assert.equal(protectedForm.status(),302);
  assert.equal(new URL(protectedForm.headers().location,origin).searchParams.get('next'),settings);

  await login(admin,process.env.ADMIN_EMAIL,process.env.ADMIN_PASSWORD,'/admin/groups');
  await admin.goto('/admin/profile?tab=integrations');
  await admin.getByRole('link',{name:'Управлять ключами'}).click();
  assert.equal(new URL(admin.url()).pathname,settings);
  const original=await issuedKey('Оплата курса',groupId,3);
  await admin.locator('body').evaluate(body=>{
    Object.defineProperty(body.ownerDocument.defaultView.navigator,'clipboard',{configurable:true,value:{
      writeText:async value=>{body.dataset.copyReceived=String(value===body.querySelector('[data-api-secret]').value);},
    }});
  });
  await admin.getByRole('button',{name:'Копировать ключ'}).click();
  await admin.getByText('Ключ скопирован.',{exact:true}).waitFor();
  assert.equal(await admin.locator('body').getAttribute('data-copy-received'),'true');
  const saved=(await db.query('SELECT secret_hash,prefix FROM enrollment_api_keys WHERE id=$1',[original.requestId])).rows[0];
  assert.ok(saved.secret_hash===createHash('sha256').update(original.secret).digest('hex'));
  assert.ok(saved.prefix===original.secret.slice(0,13));
  const duplicate=await admin.request.post(settings,{headers:{origin},form:{
    action:'create',request_id:original.requestId,name:'Оплата курса',group_id:groupId,consultation_limit:'3',
  }});
  assert.equal(duplicate.status(),400);
  assert.ok(!(await duplicate.text()).includes(original.secret));
  await admin.goto(settings);
  assert.equal(await admin.getByLabel('Новый API-ключ').count(),0);
  assert.ok(!(await admin.content()).includes(original.secret));
  await login(editor,editorEmail,password,'/admin/courses');
  assert.equal((await editor.request.get(settings)).status(),404);
  assert.equal((await editor.request.post(settings,{headers:{origin},form:{action:'create',name:'Редактор',group_id:groupId}})).status(),404);

  assert.equal((await send(original.secret,{...setup,groupId:pendingGroup})).status,400);
  for (const email of ['two@example.com,one@example.com','two,one@example.com','one\0@example.com']) {
    const invalid=await send(original.secret,{...setup,email});
    assert.equal(invalid.status,400);
    assert.equal((await invalid.json()).error.code,'invalid_email');
  }
  assert.equal((await send(original.secret,{...setup,name:'Анна\0'})).status,400);
  assert.equal((await send(original.secret,{...setup,name:'a'.repeat(17000)})).status,413);
  assert.equal((await send(original.secret,setup,{'content-type':'text/plain'})).status,415);
  const broken=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+original.secret},body:'{'});
  assert.equal((await broken.json()).error.code,'invalid_json');
  assert.equal((await send(original.secret,{...setup,email:editorEmail})).status,409);
  assert.equal((await send(original.secret,setup,{origin:'https://checkout.example.com'})).status,403);

  const simultaneous=await Promise.all([send(original.secret,setup),send(original.secret,setup)]);
  assert.deepEqual(simultaneous.map(result=>result.status).sort(),[200,201]);
  const receipts=await Promise.all(simultaneous.map(result=>result.json()));
  assert.equal(receipts[0].studentId,receipts[1].studentId);
  assert.deepEqual(receipts.map(result=>result.replayed).sort(),[false,true]);
  assert.ok(receipts.every(result=>result.status==='enrolled' && result.courseAvailable && result.groupId===groupId));
  const studentId=receipts[0].studentId;
  const invitations=async()=> (await db.query("SELECT count(*)::int AS count FROM email_outbox WHERE user_id=$1 AND kind='invite'",[studentId])).rows[0].count;
  assert.equal(await invitations(),1);
  assert.equal((await db.query('SELECT consultation_limit FROM group_memberships WHERE group_id=$1 AND user_id=$2',[groupId,studentId])).rows[0].consultation_limit,3);
  const conflicting=await send(original.secret,{...setup,name:'Другое имя'});
  assert.equal(conflicting.status,409);
  assert.equal((await conflicting.json()).error.code,'order_conflict');
  const existing=await send(original.secret,{...setup,orderId:'shop:other-'+tag,email:studentEmail.toUpperCase()});
  assert.equal(existing.status,200);
  assert.equal((await existing.json()).status,'already_enrolled');
  assert.equal(await invitations(),1);

  await student.goto(await invitationLink());
  const extra=await db.query("INSERT INTO courses(title,status) VALUES ($1,'published') RETURNING id",['Дополнительный курс '+tag]);
  await db.query("INSERT INTO course_assignments(course_id,group_id,status) VALUES ($1,$2,'active')",[extra.rows[0].id,groupId]);
  await student.getByLabel('Новый пароль',{exact:true}).fill(password);
  await student.getByRole('button',{name:'Активировать аккаунт'}).click();
  await student.getByRole('heading',{name:'Выберите курс'}).waitFor();
  assert.equal(await student.locator('.course-choice').count(),2);
  await student.locator('.course-choice[href="/courses/'+assignmentId+'"]').click();
  await student.getByRole('heading',{name:courseName,exact:true}).waitFor();
  assert.equal(new URL(student.url()).pathname,'/courses/'+assignmentId);

  const replacement=await issuedKey('Ключ после ротации',groupId,5);
  await admin.goto(settings);
  const old=admin.locator('.api-key-list > li').filter({has:admin.getByRole('heading',{name:'Оплата курса',exact:true})});
  await old.getByText('Отозвать ключ',{exact:true}).click();
  await old.getByRole('button',{name:'Подтвердить отзыв'}).click();
  await admin.getByText('Ключ отозван.',{exact:true}).waitFor();
  assert.equal((await send(original.secret,setup)).status,401);
  const rotated=await send(replacement.secret,setup);
  assert.equal(rotated.status,200);
  assert.equal((await rotated.json()).replayed,true);
  assert.equal(await invitations(),1);
  await revokeMember(groupId,studentId);
  assert.equal((await send(replacement.secret,setup)).status,200);
  assert.ok((await db.query('SELECT revoked_at FROM group_memberships WHERE group_id=$1 AND user_id=$2',[groupId,studentId])).rows[0].revoked_at);
  await student.goto('/');
  await student.getByRole('heading',{name:'Курс пока не назначен'}).waitFor();

  const pending=await issuedKey('Новый поток',pendingGroup,0);
  const waiting=await send(pending.secret,setup);
  assert.equal(waiting.status,201);
  const waitReceipt=await waiting.json();
  assert.equal(waitReceipt.studentId,studentId);
  assert.equal(waitReceipt.courseAvailable,false);
  assert.equal(waitReceipt.groupId,pendingGroup);
  await activateAssignment(pendingGroup,pendingAssignment);
  await student.goto('/');
  assert.equal(new URL(student.url()).pathname,'/courses/'+pendingAssignment);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM email_outbox WHERE user_id=$1 AND assignment_id=$2 AND kind='course'",[studentId,pendingAssignment])).rows[0].count,1);

  await admin.goto(settings);
  await screenshot(admin,'api-keys-desktop');
  await admin.setViewportSize({width:320,height:820});
  assert.equal(await admin.locator('html').evaluate(html=>html.scrollWidth),320);
  await screenshot(admin,'api-keys-mobile');
  console.log('API keys, scoped enrollment, concurrent order retries, invitation and activation, rotation, group scheduling and mobile admin passed');
} finally {
  await browser.close();
  await db.end();
}
