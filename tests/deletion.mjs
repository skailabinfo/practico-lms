import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import pg from 'pg';
import { hashPassword } from 'better-auth/crypto';

const origin = process.env.APP_ORIGIN;
const database = process.env.DATABASE_URL;
for (const url of [origin, database]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Local test services required');
}
const db = new pg.Pool({ connectionString: database });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
const page = await browser.newPage({ baseURL: origin });
const adminEmail = process.env.ADMIN_EMAIL ?? 'admin@practico.test';
const course = randomUUID(), group = randomUUID(), otherGroup = randomUUID(), student = randomUUID();
const first = randomUUID(), second = randomUUID(), assignment = randomUUID(), otherAssignment = randomUUID();
const participantEmail = student+'@practico.test';

async function count(sql, id) {
  return (await db.query(sql, [id])).rowCount;
}
async function confirm(returnPath) {
  await page.getByRole('button', {name:'Удалить навсегда'}).click();
  assert.equal(new URL(page.url()).pathname, returnPath);
  await page.getByRole('status').waitFor();
}
try {
  const {rows:[admin]} = await db.query('SELECT id FROM "user" WHERE email=$1 AND role=\'admin\'', [adminEmail]);
  await db.query("INSERT INTO courses(id,title,status) VALUES($1,'Практика работы с ИИ','published')", [course]);
  await db.query("INSERT INTO groups(id,name,timezone) VALUES($1,'Первая группа','Europe/Moscow'),($2,'Вторая группа','Europe/Moscow')", [group,otherGroup]);
  await db.query('INSERT INTO "user"(id,name,email) VALUES($1,\'Тестовый участник\',$2)', [student,participantEmail]);
  await db.query('INSERT INTO group_memberships(group_id,user_id) VALUES($1,$3),($2,$3)', [group,otherGroup,student]);
  await db.query("INSERT INTO course_assignments(id,group_id,course_id,status) VALUES($1,$2,$5,'active'),($3,$4,$5,'active')", [assignment,group,otherAssignment,otherGroup,course]);
  await db.query('INSERT INTO lessons(id,course_id,position) VALUES($1,$3,1),($2,$3,2)', [first,second,course]);
  for (const lesson of [first,second]) {
    const {rows:[revision]} = await db.query("INSERT INTO lesson_revisions(lesson_id,version,title) VALUES($1,1,'Рабочий сценарий') RETURNING id", [lesson]);
    await db.query('UPDATE lessons SET published_revision_id=$2 WHERE id=$1', [lesson,revision.id]);
    await db.query('INSERT INTO lesson_drafts(lesson_id,title) VALUES($1,\'Черновик\')', [lesson]);
    for (const access of [assignment,otherAssignment]) {
      await db.query(`INSERT INTO quiz_attempts(submission_id,user_id,assignment_id,lesson_id,course_id,revision_id,answers,score,maximum)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,'[]',1,1)`, [student,access,lesson,course,revision.id]);
    }
  }
  const {rows:[meeting]} = await db.query(`INSERT INTO course_meetings(assignment_id,lesson_id,lesson_course_id,title,starts_at,ends_at)
    VALUES($1,$2,$3,'Воркшоп',now(),now()+interval '1 hour') RETURNING id`, [otherAssignment,first,course]);
  const {rows:[slot]} = await db.query(`INSERT INTO consultation_slots(group_id,host_id,starts_at,ends_at)
    VALUES($1,$2,now(),now()+interval '30 minutes') RETURNING id`, [group,admin.id]);
  await db.query('INSERT INTO consultation_bookings(slot_id,group_id,user_id,request_id) VALUES($1,$2,$3,gen_random_uuid())',[slot.id,group,student]);
  const {rows:[invitation]} = await db.query(`INSERT INTO invitations(user_id,assignment_id,token_hash,expires_at)
    VALUES($1,$2,$3,now()+interval '3 days') RETURNING id`,[student,assignment,randomUUID()]);

  const lessonPath = '/admin/delete/lesson/'+first;
  assert.equal((await page.request.get(lessonPath, {maxRedirects:0})).status(),302);
  await page.goto('/login');
  await page.getByLabel('Email', {exact:true}).fill(adminEmail);
  await page.getByLabel('Пароль', {exact:true}).fill(process.env.ADMIN_PASSWORD ?? 'Local-practico-123');
  await page.getByRole('button', {name:'Войти',exact:true}).click();
  await page.waitForURL('**/admin/groups');
  // Removing a never-published lesson must not release its tasks as standalone homework.
  const draftId=randomUUID(), hiddenTask=randomUUID();
  await db.query('INSERT INTO lessons(id,course_id,position) VALUES($1,$2,3)',[draftId,course]);
  await db.query("INSERT INTO lesson_drafts(lesson_id,title) VALUES ($1,'Черновой урок')",[draftId]);
  await db.query("INSERT INTO homework_tasks(id,course_id,lesson_id,title,instructions) VALUES ($1,$2,$3,'Черновое задание','Задание')",[hiddenTask,course,draftId]);
  await page.goto('/admin/delete/lesson/'+draftId);
  await confirm('/admin/courses/'+course);
  assert.equal(await count('SELECT id FROM homework_tasks WHERE id=$1',hiddenTask),0);
  const post = (path, form, from = origin) => page.request.post(path, {form, headers:{origin:from}, maxRedirects:0});
  assert.equal((await page.request.get('/admin/delete/participant/'+admin.id)).status(),404);
  await page.goto('/admin/courses/'+course+'/lessons/'+first);
  await page.getByRole('link',{name:'Удалить урок'}).click();
  await page.getByRole('link',{name:'Отмена',exact:true}).click();
  assert.equal(await count('SELECT id FROM quiz_attempts WHERE lesson_id=$1',first),2);
  await page.goto(lessonPath);
  const stamp = await page.locator('[name=stamp]').inputValue();
  assert.equal((await post(lessonPath,{stamp})).status(),400);
  assert.equal((await post(lessonPath,{confirm:'delete',stamp},'https://example.test')).status(),403);
  await db.query("INSERT INTO lesson_revisions(lesson_id,version,title) VALUES($1,2,'Новая редакция')", [first]);
  assert.equal((await post(lessonPath,{confirm:'delete',stamp})).status(),409);
  await page.reload();
  await page.setViewportSize({width:360,height:800});
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
  if (process.env.DELETE_PREVIEW_PNG) await page.screenshot({path:process.env.DELETE_PREVIEW_PNG,fullPage:true});
  await confirm('/admin/courses/'+course);
  assert.equal(await count('SELECT id FROM quiz_attempts WHERE lesson_id=$1',first),0);
  assert.equal(await count('SELECT id FROM quiz_attempts WHERE lesson_id=$1',second),2);
  assert.equal(await count('SELECT id FROM lessons WHERE id=$1 AND position=1',second),1);
  assert.equal(await count('SELECT id FROM course_meetings WHERE id=$1 AND lesson_id IS NULL',meeting.id),1);
  assert.equal((await post(lessonPath,{confirm:'delete',stamp})).status(),404);
  console.log('PASS lesson deletion: cancel, stale confirmation, access checks, revisions, attempts, renumbering and workshop retention');

  await page.goto('/admin/groups/'+group);
  await page.getByRole('link',{name:'Удалить группу'}).click();
  await confirm('/admin/groups');
  assert.equal(await count('SELECT id FROM consultation_slots WHERE id=$1',slot.id),0);
  assert.equal(await count('SELECT id FROM consultation_bookings WHERE group_id=$1',group),0);
  assert.equal(await count('SELECT id FROM invitations WHERE id=$1',invitation.id),0);
  assert.equal(await count('SELECT id FROM invitations WHERE assignment_id=$1 AND revoked_at IS NULL',otherAssignment),1);
  assert.equal(await count('SELECT id FROM quiz_attempts WHERE assignment_id=$1',otherAssignment),1);
  console.log('PASS group deletion: bookings and scoped quiz results removed, other membership and replacement invitation retained');

  await page.goto('/admin/courses/'+course);
  await page.locator('.program-more > summary').click();
  await page.getByRole('link',{name:'Удалить курс'}).click();
  await confirm('/admin/courses');
  assert.equal(await count('SELECT id FROM quiz_attempts WHERE course_id=$1',course),0);
  assert.equal(await count('SELECT id FROM course_assignments WHERE course_id=$1',course),0);
  assert.equal(await count('SELECT id FROM lessons WHERE course_id=$1',course),0);
  assert.equal(await count('SELECT id FROM course_meetings WHERE id=$1',meeting.id),0);
  assert.equal(await count('SELECT user_id FROM group_memberships WHERE user_id=$1',student),1);
  console.log('PASS course deletion: program, schedule and quiz history removed; group and student retained');

  const participantPassword = randomUUID();
  await db.query('UPDATE "user" SET activated_at=now(),"emailVerified"=true WHERE id=$1', [student]);
  await db.query(`INSERT INTO account(id,"userId","accountId","providerId",password)
    VALUES($1,$2,$2,'credential',$3)`, [randomUUID(),student,await hashPassword(participantPassword)]);
  const participant = await browser.newPage({baseURL:origin});
  await participant.goto('/login');
  await participant.getByLabel('Email',{exact:true}).fill(participantEmail);
  await participant.getByLabel('Пароль',{exact:true}).fill(participantPassword);
  await participant.getByRole('button',{name:'Войти',exact:true}).click();
  await participant.waitForURL('**/courses');
  const accountPath = '/admin/delete/participant/'+student;
  assert.equal((await participant.request.get(accountPath)).status(),404);
  assert.equal((await participant.request.post(accountPath,{form:{confirm:'delete'},headers:{origin}})).status(),404);
  await db.query(`INSERT INTO verification(id,identifier,value,"expiresAt") VALUES($1,$1,$2,now()+interval '1 hour')`,[randomUUID(),student]);
  await page.getByRole('button',{name:'Открыть навигацию'}).click();
  await page.getByRole('link',{name:'Группы',exact:true}).click();
  await page.getByRole('link',{name:'Все участники',exact:true}).click();
  const roster=page.locator('[data-roster]');
  const participantRow=roster.getByRole('listitem').filter({hasText:participantEmail});
  await participantRow.locator('summary').click();
  await participantRow.getByRole('link',{name:/Открыть карточку/}).click();
  await page.getByRole('link',{name:'Удалить аккаунт'}).click();
  await confirm('/admin/groups/participants');
  assert.equal(await count('SELECT id FROM "user" WHERE id=$1',student),0);
  assert.equal(await count('SELECT user_id FROM group_memberships WHERE user_id=$1',student),0);
  assert.equal(await count('SELECT id FROM session WHERE "userId"=$1',student),0);
  assert.equal(await count('SELECT id FROM verification WHERE value=$1',student),0);
  assert.equal(await count('SELECT id FROM "user" WHERE id=$1',admin.id),1);
  assert.equal((await participant.request.get('/courses',{maxRedirects:0})).status(),302);
  console.log('PASS participant deletion: account and memberships removed; administrator protected');
} finally {
  await browser.close();
  await db.end();
}
