import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Buffer } from 'node:buffer';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { db, transaction } from '../src/server/db.ts';
import { passwordHash, setCredential } from '../src/server/auth.ts';
import { activateAssignment, assignCourse, createCourse, createGroup, publishCourse } from '../src/server/admin.ts';
import { lessonForm, writeLesson } from '../src/server/lesson-editor.ts';

const base=process.env.APP_ORIGIN;
const mailpit=process.env.MAILPIT_URL ?? 'http://127.0.0.1:18025';
for (const url of [base,mailpit,process.env.DATABASE_URL]) assert.ok(['127.0.0.1','localhost'].includes(new URL(url).hostname));
async function capture(page,name) {
  if (!process.env.DEMO_DIR) return;
  await mkdir(process.env.DEMO_DIR,{recursive:true});
  await page.locator('html').evaluate(root=>root.ownerDocument.fonts.ready.then(()=>true));
  await page.screenshot({path:join(process.env.DEMO_DIR,name+'.png'),animations:'disabled'});
}
const uid=randomUUID();
const password=randomBytes(20).toString('hex');
const adminEmail='owner+'+uid+'@practico.test';
const editorEmail='editor+'+uid+'@practico.test';
const studentEmail='member+'+uid+'@practico.test';
const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
const admin=await browser.newPage({baseURL:base});
const editor=await browser.newPage({baseURL:base,viewport:{width:390,height:844}});
for (const page of [admin,editor]) page.setDefaultTimeout(8000);
const form = values => {
  const data=new globalThis.FormData();
  for (const [key,value] of Object.entries(values)) data.set(key,value);
  return data;
};
async function emailTo(email,subject,count=1) {
  for (let i=0;i<70;i++) {
    const result=await (await fetch(mailpit+'/api/v1/search?query='+encodeURIComponent('to:'+email))).json();
    const messages=result.messages.filter(x=>x.Subject===subject);
    if (messages.length>=count) return (await fetch(mailpit+'/api/v1/message/'+messages[0].ID)).json();
    await delay(500);
  }
  throw Error('Ожидаемое письмо не получено');
}
const linkFrom = message => new URL(message.Text.match(/https?:\/\/[^\s]+\/invite\?token=[\w-]+/)[0]);
const {rows:[previous]}=await db.query('SELECT subject,body FROM mail_templates WHERE invitation');
const subject='Практикум '+uid;
try {
  await transaction(async connection => {
    await connection.query(`INSERT INTO "user"(id,name,email,role,"emailVerified",activated_at) VALUES ($1,'QA',$2,'admin',true,now())`,[uid,adminEmail]);
    await setCredential(connection,uid,await passwordHash(password));
  });
  await admin.goto('/login');
  await admin.getByLabel('Email',{exact:true}).fill(adminEmail);
  await admin.getByLabel('Пароль',{exact:true}).fill(password);
  await admin.getByRole('button',{name:'Войти'}).click();
  await admin.getByRole('link',{name:'Профиль',exact:true}).click();
  await admin.getByRole('navigation',{name:'Настройки кабинета'}).getByRole('link',{name:'Интеграции'}).click();
  await capture(admin,'integrations');
  const calendar=admin.locator('#google-calendar');
  assert.equal(await calendar.getByLabel('Адрес возврата').inputValue(),base+'/admin/google-calendar/callback');
  await admin.getByRole('link',{name:'Команда',exact:true}).click();
  await admin.getByRole('link',{name:'Добавить редактора',exact:true}).click();
  await admin.getByLabel('Имя редактора').fill('Редактор QA');
  await admin.getByLabel('Email редактора').fill(editorEmail);
  await admin.getByRole('button',{name:'Отправить приглашение'}).click();
  const activation=linkFrom(await emailTo(editorEmail,'Приглашение в команду Practico'));
  await editor.goto(activation.href);
  await editor.getByLabel('Новый пароль').fill(password);
  await editor.getByRole('button',{name:'Активировать аккаунт'}).click();
  const settings=editor.getByRole('navigation',{name:'Настройки кабинета'});
  await settings.getByRole('link',{name:'Интеграции'}).click();
  await editor.getByRole('heading',{name:'Интеграции'}).waitFor();
  assert.equal(await editor.getByLabel('Адрес MCP-сервера').inputValue(),base+'/mcp');
  assert.equal(await editor.locator('#google-calendar').count(),0);
  assert.equal((await editor.request.post('/admin/profile',{form:{action:'connect-calendar'},headers:{origin:base},maxRedirects:0})).status(),404);
  await editor.getByRole('tab',{name:'Codex',exact:true}).click();
  assert.match(await editor.getByLabel('Команды подключения').inputValue(),/codex mcp login practico/);
  await editor.setViewportSize({width:320,height:810});
  assert.ok(await editor.locator('html').evaluate(root=>root.scrollWidth<=root.clientWidth));
  await capture(editor,'mcp-mobile');
  await settings.getByRole('link',{name:'Профиль',exact:true}).click();
  await editor.getByLabel('Текущий пароль').fill(password);
  await editor.getByLabel('Новый пароль',{exact:true}).fill(password+'2');
  await editor.getByLabel('Повторите новый пароль').fill(password+'2');
  await editor.getByRole('button',{name:'Сохранить пароль'}).click();
  await editor.getByText('Пароль изменен.',{exact:true}).waitFor();
  assert.ok(await editor.locator('html').evaluate(root=>root.scrollWidth<=root.clientWidth));
  assert.equal((await editor.goto('/admin/team')).status(),404);
  assert.equal((await editor.goto('/admin/mail')).status(),404);
  console.log('Editor email activation, mobile profile, personal MCP URL, password change and restricted access passed');

  const group=await createGroup(form({name:'Группа '+uid}));
  const course=await createCourse(form({
    title:'Практическое применение и внедрение ИИ в компании',
    description:'От работы с моделями и агентами до создания приложений и корпоративной архитектуры.',
  }));
  await writeLesson(course.id,null,lessonForm({title:'Урок',video:'',notes:'Материал',notesFormat:'markdown',quiz:[]},''),true);
  await publishCourse(course.id);
  assert.equal((await editor.goto('/admin/courses')).status(),200);
  const coursePath='/admin/courses/'+course.id;
  const row=editor.locator(`a[href="${coursePath}"]`);
  await row.evaluate(link => link.ownerDocument.fonts.ready.then(() => true));
  for (const width of [320,820,1440]) {
    await editor.setViewportSize({width,height:900});
    const layout=await row.evaluate(link => {
      const copy=link.querySelector('.directory-copy').getBoundingClientRect();
      const badge=link.querySelector('.status').getBoundingClientRect();
      const title=link.querySelector('strong').firstChild;
      const word=link.ownerDocument.createRange();
      word.setStart(title,0);
      word.setEnd(title,title.textContent.indexOf(' '));
      return {wordLines:word.getClientRects().length, stacked:badge.top>=copy.bottom, inline:badge.left>=copy.right};
    });
    assert.equal(layout.wordLines,1,`Course name breaks within a word at ${width}px`);
    assert.ok(width===1440 ? layout.inline : layout.stacked,`Misplaced publication status at ${width}px`);
  }
  await row.press('Enter');
  await editor.waitForURL(url => url.pathname===coursePath);
  console.log('Published course row fits phone, narrow panel and desktop widths and opens by keyboard');
  const assignment=await assignCourse(group.id,course.id);
  await activateAssignment(group.id,assignment.id);
  await admin.goto('/admin/mail?edit=invite');
  await admin.getByLabel('Тема письма').fill(subject);
  await admin.getByLabel('Текст письма').fill('Добро пожаловать, {{имя}}. Ваш курс — {{курс}}.');
  await admin.getByRole('button',{name:'Предпросмотр'}).click();
  await admin.frameLocator('iframe').getByText('Добро пожаловать, Анна. Ваш курс — Первый курс.').waitFor();
  await admin.getByRole('button',{name:'Сохранить шаблон'}).click();
  const path='/admin/groups/'+group.id;
  await admin.goto(path);
  const csv='Имя,Email\nАнна,'+studentEmail;
  const upload=async content => {
    await admin.getByText('Импорт из CSV',{exact:true}).click();
    await admin.getByLabel('Файл участников').setInputFiles({name:'members.csv',mimeType:'text/csv',buffer:Buffer.from(content)});
    await admin.getByRole('button',{name:'Импортировать участников'}).click();
  };
  await upload(csv);
  await admin.getByText(/Добавлено участников: 1/).waitFor();
  const csvResponse=await admin.request.get(path+'/members.csv');
  assert.equal(csvResponse.status(),200);
  assert.ok((await csvResponse.text()).includes('"Анна","'+studentEmail+'","0"'));
  await upload(csv);
  await admin.getByText(/Уже в группе: 1/).waitFor();
  const original=await emailTo(studentEmail,subject);
  assert.ok(original.Text.includes('Добро пожаловать, Анна. Ваш курс — '+course.title));
  const rosterRow=admin.locator('[data-participant]').filter({hasText:studentEmail});
  assert.equal(await rosterRow.locator('details').getAttribute('open'),null);
  await rosterRow.locator('summary').press('Enter');
  await rosterRow.getByRole('link',{name:/Открыть карточку/}).click();
  const participantUrl=new URL(admin.url());
  assert.equal(participantUrl.searchParams.get('group'),group.id);
  assert.equal((await editor.request.get(participantUrl.href)).status(),404);
  assert.equal((await admin.request.get(participantUrl.pathname+'?group='+randomUUID())).status(),404);
  await admin.getByText('Изменить лимит',{exact:true}).click();
  await admin.getByLabel('Лимит консультаций',{exact:true}).fill('3');
  await admin.getByRole('button',{name:'Сохранить лимит'}).click();
  await admin.getByText('Количество консультаций сохранено.',{exact:true}).waitFor();
  await admin.getByRole('link',{name:/К группе/}).click();
  assert.notEqual(await rosterRow.locator('details').getAttribute('open'),null);
  await admin.setViewportSize({width:320,height:800});
  assert.ok(await rosterRow.locator('summary').evaluate(el=>el.getBoundingClientRect().right<=el.ownerDocument.documentElement.clientWidth));
  await rosterRow.evaluate(el=>el.scrollIntoView({block:'center'}));
  const rowLayout=await rosterRow.locator('summary').evaluate(el=>{
    const name=el.querySelector('strong').getBoundingClientRect();
    const status=el.querySelector('.status').getBoundingClientRect();
    const arrow=el.querySelector('.roster-chevron').getBoundingClientRect();
    return {aligned:Math.abs(name.x-status.x)<2,below:status.top>=name.bottom,arrowRight:arrow.left>=status.right};
  });
  assert.deepEqual(rowLayout,{aligned:true,below:true,arrowRight:true});
  await capture(admin,'participant-roster-mobile');
  await admin.setViewportSize({width:1280,height:840});
  await rosterRow.getByRole('link',{name:/Открыть карточку/}).click();
  await capture(admin,'participant-card');
  await admin.getByRole('button',{name:'Отправить приглашение еще раз'}).click();
  const repeatSubject=(await db.query('SELECT subject FROM mail_templates WHERE repeat_access')).rows[0].subject;
  const resent=await emailTo(studentEmail,repeatSubject);
  assert.notEqual(linkFrom(resent).href,linkFrom(original).href);
  assert.equal((await admin.request.get(linkFrom(original).href)).status(),404);
  assert.equal((await admin.request.get(linkFrom(resent).href)).status(),200);
  console.log('Group CSV upload, duplicate import, export, default zero, invitation personalization and resend passed');

  const temporary=resent.Text.match(/Временный пароль: ([\w-]+)/)[1];
  assert.ok(resent.Text.includes('Логин: '+studentEmail));
  const participant=await browser.newPage({baseURL:base});
  await participant.goto('/login');
  await participant.getByLabel('Email',{exact:true}).fill(studentEmail);
  await participant.getByLabel('Пароль',{exact:true}).fill(temporary);
  await participant.getByRole('button',{name:'Войти',exact:true}).click();
  await participant.getByLabel('Новый пароль').fill(password);
  await participant.getByRole('button',{name:'Активировать аккаунт'}).click();
  await participant.waitForURL('**/courses/**');
  assert.equal((await admin.request.get(linkFrom(resent).href)).status(),404);
  const customSubject='Расписание '+uid;
  const mainNav=admin.getByRole('navigation',{name:'Основная навигация'});
  await mainNav.getByRole('link',{name:'Письма',exact:true}).click();
  assert.equal(await mainNav.getByRole('link',{name:'Письма',exact:true}).getAttribute('aria-current'),'page');
  assert.equal(await admin.getByRole('navigation',{name:'Настройки кабинета'}).count(),0);
  await admin.getByRole('link',{name:'Создать шаблон'}).click();
  await admin.getByLabel('Тема письма').fill(customSubject);
  await admin.getByLabel('Загрузить HTML').setInputFiles({name:'mail.html',mimeType:'text/html',buffer:Buffer.from('<h2>Здравствуйте, {{имя}}!</h2><p>Группа {{группа}}.</p>')});
  await admin.getByRole('button',{name:'Предпросмотр'}).click();
  await admin.frameLocator('iframe').getByRole('heading',{name:'Здравствуйте, Анна!'}).waitFor();
  await admin.getByRole('button',{name:'Сохранить шаблон'}).click();
  await capture(admin,'templates');
  const customRow=admin.locator('.mail-library li').filter({hasText:customSubject});
  await customRow.getByRole('link',{name:'Использовать',exact:true}).click();
  await admin.getByLabel('Группа',{exact:true}).selectOption(group.id);
  await admin.getByRole('button',{name:'Предпросмотр письма'}).click();
  await admin.frameLocator('iframe[title="Письмо перед отправкой"]').getByRole('heading',{name:'Здравствуйте, Анна!'}).waitFor();
  assert.equal((await db.query('SELECT count(*) AS n FROM mail_batches WHERE subject=$1',[customSubject])).rows[0].n,'0');
  await admin.getByRole('button',{name:'Отправить 1 письмо'}).click();
  assert.ok((await emailTo(studentEmail,customSubject)).HTML.includes('<h2>Здравствуйте, Анна!</h2>'));
  await admin.getByRole('link',{name:'Шаблоны',exact:true}).click();
  const accessRow=admin.locator('.mail-library li').filter({hasText:'Повторная отправка доступа'});
  const accessSubject=await accessRow.locator('.mail-row-title a').innerText();
  await accessRow.getByRole('link',{name:'Использовать',exact:true}).click();
  await admin.getByRole('radio',{name:'Отдельные участники'}).check();
  await admin.getByRole('searchbox',{name:'Найти участника'}).fill(studentEmail);
  await admin.getByRole('checkbox',{name:'Анна '+studentEmail}).check();
  await admin.getByRole('button',{name:'Предпросмотр письма'}).click();
  await admin.getByRole('button',{name:'Отправить 1 письмо'}).click();
  const accessMail=await emailTo(studentEmail,accessSubject,2);
  assert.ok(accessMail.Text.includes('Логин: '+studentEmail));
  assert.ok(!accessMail.Text.includes('Временный пароль'));

  const {rows:[person]}=await db.query('SELECT id FROM "user" WHERE email=$1',[studentEmail]);
  const otherGroup=randomUUID(), otherUser=randomUUID(), skipped=randomUUID();
  const otherEmail='second+'+uid+'@practico.test';
  await transaction(async conn=>{
    await conn.query("INSERT INTO groups(id,name,timezone) VALUES ($1,'Второй поток','Europe/Moscow')",[otherGroup]);
    await conn.query(`INSERT INTO "user"(id,name,email,role,"emailVerified",activated_at) VALUES
      ($1,'Борис',$2,'student',true,now()),($3,'Вне выборки',$4,'student',true,now())`,[otherUser,otherEmail,skipped,skipped+'@practico.test']);
    await conn.query('INSERT INTO group_memberships(group_id,user_id) VALUES ($1,$2),($1,$3),($1,$4)',[otherGroup,otherUser,person.id,skipped]);
  });
  const {rows:[template]}=await db.query('SELECT id FROM mail_templates WHERE subject=$1',[customSubject]);
  const postAudience=(entries)=>admin.request.post('/admin/mail?view=send',{
    headers:{origin:base,'content-type':'application/x-www-form-urlencoded'},
    data:new globalThis.URLSearchParams([['template',template.id],['mode','people'],...entries]).toString(),
    maxRedirects:0,
  });
  assert.equal((await postAudience([['action','review']])).status(),400);
  assert.equal((await postAudience([['action','review'],['member',otherUser],['group-'+otherUser,group.id]])).status(),400);
  assert.equal((await postAudience([['action','send'],['member',otherUser],['group-'+otherUser,otherGroup]])).status(),400);
  // A participant can belong to two groups but still receives a single personalized copy.
  await admin.getByRole('link',{name:'Шаблоны',exact:true}).click();
  await customRow.getByRole('link',{name:'Использовать',exact:true}).click();
  await admin.getByRole('radio',{name:'Отдельные участники'}).check();
  assert.equal(await admin.getByRole('checkbox',{name:'Анна '+studentEmail}).count(),1);
  await admin.getByRole('checkbox',{name:'Анна '+studentEmail}).check();
  await admin.getByLabel('Группа для '+studentEmail,{exact:true}).selectOption(group.id);
  const search=admin.getByRole('searchbox',{name:'Найти участника'});
  await search.fill(otherEmail);
  await admin.getByRole('checkbox',{name:'Борис '+otherEmail}).check();
  await admin.setViewportSize({width:320,height:800});
  assert.equal(await admin.locator('html').evaluate(el=>el.scrollWidth),320);
  await capture(admin,'mail-composer-mobile');
  await admin.getByRole('button',{name:'Предпросмотр письма'}).click();
  await admin.getByRole('heading',{name:'Получатели · 2'}).waitFor();
  await admin.getByRole('list',{name:'Список адресатов'}).getByRole('button',{name:/Борис/}).click();
  await admin.frameLocator('iframe').getByText('Группа Второй поток.').waitFor();
  await admin.frameLocator('iframe').getByRole('heading',{name:'Здравствуйте, Борис!'}).waitFor();
  assert.equal(await admin.locator('html').evaluate(el=>el.scrollWidth),320);
  await capture(admin,'mail-review-mobile');
  await admin.setViewportSize({width:1280,height:840});
  await capture(admin,'mail-review-desktop');
  await admin.getByRole('button',{name:'Изменить выбор'}).click();
  assert.equal(await admin.getByRole('checkbox',{checked:true}).count(),2);
  assert.equal(await admin.getByLabel('Группа для '+studentEmail,{exact:true}).inputValue(),group.id);
  await admin.getByRole('button',{name:'Предпросмотр письма'}).click();
  await db.query('UPDATE "user" SET name=$2 WHERE id=$1',[otherUser,'Борис Иванов']);
  await admin.getByRole('button',{name:'Отправить 2 письма'}).click();
  await admin.getByRole('alert').getByText(/изменились/).waitFor();
  assert.equal((await db.query('SELECT count(*) AS n FROM mail_batches WHERE subject=$1',[customSubject])).rows[0].n,'1');
  await admin.getByRole('button',{name:'Предпросмотр письма'}).click();
  const confirmation=await admin.locator('form.mail-confirm').evaluate(form=>{
    const window=form.ownerDocument.defaultView;
    const data=new window.URLSearchParams(new window.FormData(form));data.set('action','send');return data.toString();
  });
  const confirmedId=new globalThis.URLSearchParams(confirmation).get('request_id');
  await admin.getByRole('button',{name:'Отправить 2 письма'}).click();
  await admin.getByRole('heading',{name:'История отправок'}).waitFor();
  const again=await admin.request.post('/admin/mail?view=send',{headers:{origin:base,'content-type':'application/x-www-form-urlencoded'},data:confirmation,maxRedirects:0});
  assert.equal(again.status(),303);
  const delivery=await db.query('SELECT o.user_id FROM email_outbox o JOIN mail_batches b ON b.id=o.batch_id WHERE b.dispatch_id=$1',[confirmedId]);
  assert.deepEqual(delivery.rows.map(item=>item.user_id).sort(),[person.id,otherUser].sort());
  assert.ok((await emailTo(otherEmail,customSubject)).HTML.includes('Здравствуйте, Борис Иванов!'));
  const history=admin.locator('.panel li').filter({hasText:customSubject}).filter({hasText:'Получателей: 2'});
  assert.equal(await history.count(),1);
  await admin.getByRole('link',{name:'Шаблоны',exact:true}).click();
  await customRow.getByRole('link',{name:/Удалить/}).click();
  await admin.getByRole('button',{name:'Удалить шаблон'}).click();
  assert.equal(await customRow.count(),0);
  console.log('Temporary login, HTML upload, preview, group and individual delivery, access resend and template deletion passed');
} finally {
  if (previous) await db.query('UPDATE mail_templates SET subject=$1,body=$2 WHERE invitation AND subject=$3',[previous.subject,previous.body,subject]);
  else await db.query('DELETE FROM mail_templates WHERE invitation AND subject=$1',[subject]);
  await browser.close();
  await db.end();
}
