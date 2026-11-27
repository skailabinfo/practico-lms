import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { passwordHash, setCredential } from '../src/server/auth.ts';
import { db, transaction } from '../src/server/db.ts';

const base=process.env.APP_ORIGIN;
const mailpit=process.env.MAILPIT_URL ?? 'http://127.0.0.1:18025';
for (const url of [base,mailpit,process.env.DATABASE_URL]) {
  assert.ok(['127.0.0.1','localhost'].includes(new URL(url).hostname));
}
const tag=randomUUID().slice(0,8);
const password=randomUUID();
const teacherEmail='teacher+'+tag+'@practico.test';
const studentId=randomUUID(), peerId=randomUUID();
const emailFor=id=>id+'@practico.test';
const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
const page=()=>browser.newPage({baseURL:base,viewport:{width:1280,height:850}});
const [admin,teacher,student,peer]=await Promise.all([page(),page(),page(),page()]);
for (const target of [admin,teacher,student,peer]) target.setDefaultTimeout(8000);
async function login(target,email,secret) {
  await target.goto('/login');
  await target.getByLabel('Email',{exact:true}).fill(email);
  await target.getByLabel('Пароль',{exact:true}).fill(secret);
  await target.getByRole('button',{name:'Войти',exact:true}).click();
}
async function teamInviteUrl() {
  for (let i=0;i<60;i++) {
    const result=await (await fetch(mailpit+'/api/v1/search?query='+encodeURIComponent('to:'+teacherEmail))).json();
    const id=result.messages[0]?.ID;
    if (id) {
      const mail=await (await fetch(mailpit+'/api/v1/message/'+id)).json();
      assert.match(mail.Text,/кабинет преподавателя/);
      return mail.Text.match(/https?:\/\/[^\s]+\/invite\?token=[\w-]+/)[0];
    }
    await delay(500);
  }
  throw Error('Missing teacher invitation in local Mailpit');
}
try {
  const hashed=await passwordHash(password);
  const [groupId,groupB,courseA,courseB,first,second,other]=Array.from({length:7},()=>randomUUID());
  await transaction(async client=>{
    for (const id of [studentId,peerId]) {
      await client.query(`INSERT INTO "user"(id,name,email,role,"emailVerified",activated_at) VALUES ($1,$2,$3,'student',true,now())`,[id,'Студент '+id.slice(0,4),emailFor(id)]);
      await setCredential(client,id,hashed);
    }
    await client.query("INSERT INTO groups(id,name,timezone) VALUES ($1,$2,'Europe/Moscow'),($3,$4,'Europe/Moscow')",[groupId,'Группа '+tag,groupB,'Параллельная '+tag]);
    await client.query("INSERT INTO courses(id,title,status) VALUES ($1,$2,'published'),($3,$4,'published')",[courseA,'Практика '+tag,courseB,'Проект '+tag]);
    await client.query("INSERT INTO course_assignments(id,course_id,group_id,status) VALUES ($1,$2,$3,'active'),($4,$5,$3,'active'),($6,$2,$7,'active')",[first,courseA,groupId,second,courseB,other,groupB]);
    await client.query('INSERT INTO group_memberships(user_id,group_id) VALUES ($1,$2),($3,$2)',[studentId,groupId,peerId]);
  });
  await login(admin,process.env.ADMIN_EMAIL,process.env.ADMIN_PASSWORD);
  assert.equal((await admin.goto('/admin/team')).status(),200);
  await admin.getByRole('heading',{name:'Команда',exact:true}).waitFor();
  await admin.getByLabel('Роль',{exact:true}).selectOption('teacher');
  await admin.getByLabel('Имя сотрудника').fill('Преподаватель '+tag);
  await admin.getByLabel('Email сотрудника').fill(teacherEmail);
  await admin.getByRole('button',{name:'Отправить приглашение'}).click();
  await teacher.goto(await teamInviteUrl());
  await teacher.getByLabel('Новый пароль').fill(password);
  await teacher.getByRole('button',{name:'Активировать аккаунт'}).click();
  await teacher.getByRole('heading',{name:'Мои группы'}).waitFor();
  assert.equal((await teacher.request.get('/admin/groups')).status(),404);
  assert.equal((await teacher.request.get('/teacher/'+first)).status(),404);
  const teamRow=admin.locator('li.toolbar').filter({hasText:teacherEmail});
  await teamRow.locator('summary').click();
  await teamRow.getByLabel('Курс и группа').selectOption(first);
  await teamRow.getByRole('button',{name:'Назначить преподавателя'}).click();
  await teacher.reload();
  await teacher.getByRole('link',{name:new RegExp('Группа '+tag)}).click();
  await teacher.getByLabel('Название задания').fill('План проекта');
  await teacher.getByLabel('Условие задания').fill('Опишите результат и приложите расчеты.');
  await teacher.getByRole('button',{name:'Выдать задание группе'}).click();
  await teacher.getByText('Задание доступно группе.').waitFor();
  const teacherPath=new URL(teacher.url()).pathname;
  const taskId=teacherPath.split('/').pop();
  const assignmentPath='/courses/'+first+'/homework';
  const taskPath=assignmentPath+'/'+taskId;
  await login(student,emailFor(studentId),password);
  await student.getByRole('heading',{name:'Выберите курс'}).waitFor();
  assert.equal(await student.locator('.course-choice').count(),2);
  await student.locator('a.course-choice[href="/courses/'+first+'"]').click();
  await student.locator('.study-sidebar').getByRole('link',{name:'Домашние задания'}).click();
  await student.getByRole('link',{name:/План проекта/}).click();
  assert.equal(new URL(student.url()).pathname,taskPath);
  assert.equal((await student.request.get('/courses/'+second+'/homework/'+taskId)).status(),404);
  assert.equal((await teacher.request.get('/teacher/'+other+'/'+taskId)).status(),404);
  await login(peer,emailFor(peerId),password);
  await peer.goto(taskPath);
  const revision=await student.locator('input[name=revision]').inputValue();
  const sendAnswer=(form)=>student.request.post(taskPath,{multipart:form,headers:{origin:base},maxRedirects:0});
  const tooLarge=await sendAnswer({revision,previous:'',files:{name:'big.dat',mimeType:'application/octet-stream',buffer:Buffer.alloc(10*1024*1024+1)}});
  assert.equal(tooLarge.status(),400);
  assert.match(await tooLarge.text(),/10 МБ/);
  await student.getByLabel('Текст ответа').fill('Первый вариант работы');
  await student.getByLabel('Ссылка на работу').fill('https://example.test/work');
  const bytes=Buffer.alloc(1024*1024+32,65);
  await student.getByLabel('Файлы',{exact:true}).setInputFiles({name:'расчет.csv',mimeType:'text/csv',buffer:bytes});
  await student.getByRole('button',{name:'Отправить на проверку'}).click();
  await student.getByText('Работа отправлена преподавателю.').waitFor();
  assert.equal((await sendAnswer({revision,previous:'',answer:'Повторная отправка'})).status(),400);
  const file=await student.getByRole('link',{name:'расчет.csv'}).getAttribute('href');
  assert.equal((await peer.request.get(file)).status(),404);
  await peer.reload();
  assert.equal(await peer.getByText('Первый вариант работы').count(),0);
  const attachment=await teacher.request.get(file);
  assert.equal(attachment.status(),200);
  assert.match(attachment.headers()['content-disposition'],/attachment/);
  assert.deepEqual(await attachment.body(),bytes);
  await teacher.reload();
  await teacher.getByRole('button',{name:'Вернуть на доработку'}).click();
  await teacher.getByRole('alert').waitFor();
  await teacher.getByLabel('Комментарий',{exact:true}).fill('Добавьте срок.');
  await teacher.getByRole('button',{name:'Вернуть на доработку'}).click();
  await teacher.getByText('Результат проверки доступен студенту.').waitFor();
  await student.reload();
  await student.getByText('Добавьте срок.').waitFor();
  await student.getByLabel('Файлы',{exact:true}).setInputFiles({name:'план.txt',mimeType:'text/plain',buffer:Buffer.from('Срок указан')});
  await student.getByRole('button',{name:'Отправить на проверку'}).click();
  await student.getByRole('link',{name:'план.txt'}).waitFor();
  await teacher.reload();
  await teacher.getByRole('button',{name:'Принять работу'}).click();
  await student.reload();
  await student.getByText('Принято',{exact:true}).waitFor();
  assert.equal(await student.getByRole('button',{name:'Отправить на проверку'}).count(),0);
  await student.locator('summary').filter({hasText:'Предыдущие попытки'}).click();
  await student.getByRole('link',{name:'расчет.csv'}).waitFor();
  await student.setViewportSize({width:320,height:780});
  assert.ok(await student.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth));
  const teacherProfile=await teacher.goto('/teacher/profile');
  assert.equal(teacherProfile.status(),200);
  await teacher.getByLabel('Текущий пароль',{exact:true}).waitFor();
  await teacher.setViewportSize({width:320,height:780});
  await teacher.goto(teacherPath);
  assert.ok(await teacher.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await admin.goto('/admin/team');
  await teamRow.locator('summary').click();
  await teamRow.getByRole('button',{name:'Снять назначение'}).click();
  assert.equal((await teacher.request.get(file)).status(),404);
  assert.equal((await teacher.request.get(teacherPath)).status(),404);
  assert.equal((await student.request.get(file)).status(),200);
  await db.query('UPDATE group_memberships SET revoked_at=now() WHERE user_id=$1 AND group_id=$2',[studentId,groupId]);
  assert.equal((await student.request.get(file)).status(),404);
  assert.equal((await student.request.get(taskPath)).status(),404);
  console.log('PASS teacher invitation, assignment, two-course choice, private submissions and files, revision, acceptance and revoked access');
} finally {
  await browser.close();
  await db.end();
}
