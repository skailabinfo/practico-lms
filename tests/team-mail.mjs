import assert from 'node:assert/strict';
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
  const calendar=admin.locator('#google-calendar');
  assert.equal(await calendar.getByLabel('Адрес возврата').inputValue(),base+'/admin/google-calendar/callback');
  await admin.getByRole('link',{name:'Команда',exact:true}).click();
  await admin.getByLabel('Имя редактора').fill('Редактор QA');
  await admin.getByLabel('Email редактора').fill(editorEmail);
  await admin.getByRole('button',{name:'Отправить приглашение'}).click();
  const activation=linkFrom(await emailTo(editorEmail,'Приглашение в команду Practico'));
  await editor.goto(activation.href);
  await editor.getByLabel('Новый пароль').fill(password);
  await editor.getByRole('button',{name:'Активировать аккаунт'}).click();
  await editor.getByRole('heading',{name:'Интеграции'}).waitFor();
  assert.equal(await editor.getByLabel('Адрес MCP-сервера').inputValue(),base+'/mcp');
  assert.equal(await editor.locator('#google-calendar').count(),0);
  assert.equal((await editor.request.post('/admin/profile',{form:{action:'connect-calendar'},headers:{origin:base},maxRedirects:0})).status(),404);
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
  await admin.getByText('Добро пожаловать, Анна. Ваш курс — Первый курс.').waitFor();
  await admin.getByRole('button',{name:'Сохранить шаблон'}).click();
  const path='/admin/groups/'+group.id;
  await admin.goto(path);
  const csv='Имя,Email\nАнна,'+studentEmail;
  const upload=async content => {
    await admin.getByText('Импорт участников из CSV',{exact:true}).click();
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
  await admin.getByRole('button',{name:'Отправить приглашение еще раз'}).click();
  const resent=await emailTo(studentEmail,subject,2);
  assert.notEqual(linkFrom(resent).href,linkFrom(original).href);
  assert.equal((await admin.request.get(linkFrom(original).href)).status(),404);
  assert.equal((await admin.request.get(linkFrom(resent).href)).status(),200);
  console.log('Group CSV upload, duplicate import, export, default zero, invitation personalization and resend passed');

  await admin.goto('/admin/mail');
  await admin.getByLabel('Тема письма').fill('Расписание '+uid);
  await admin.getByLabel('Текст письма').fill('Здравствуйте, {{имя}}! Группа {{группа}}.');
  await admin.getByRole('button',{name:'Сохранить шаблон'}).click();
  await admin.getByLabel('Шаблон письма').selectOption({label:'Расписание '+uid});
  await admin.getByLabel('Получатели').selectOption(group.id);
  await admin.getByLabel('Подтверждаю отправку').check();
  await admin.getByRole('button',{name:'Отправить группе'}).click();
  assert.ok((await emailTo(studentEmail,'Расписание '+uid)).Text.includes('Здравствуйте, Анна! Группа '+group.name));
  console.log('Saved group email template and personalized Mailpit delivery passed');
} finally {
  if (previous) await db.query('UPDATE mail_templates SET subject=$1,body=$2 WHERE invitation AND subject=$3',[previous.subject,previous.body,subject]);
  else await db.query('DELETE FROM mail_templates WHERE invitation AND subject=$1',[subject]);
  await browser.close();
  await db.end();
}
