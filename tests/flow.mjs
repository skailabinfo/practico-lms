import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import pg from 'pg';

const origin = process.env.APP_ORIGIN ?? 'http://localhost:4328';
const mailpit = process.env.MAILPIT_URL ?? 'http://127.0.0.1:18025';
const adminEmail = process.env.ADMIN_EMAIL ?? 'admin@practico.test';
const adminPassword = process.env.ADMIN_PASSWORD ?? 'Local-practico-123';
const password = 'Local-participant-123';
const demoDir = process.env.DEMO_DIR;
const unique = Date.now().toString(36).slice(-6);
const emailA = `anna+${unique}@practico.test`;
const emailB = `oleg+${unique}@practico.test`;
const course = 'ИИ в рабочих процессах';
const lesson = 'Первый рабочий сценарий для команды';
const secondLesson = 'Как проверить результат и подготовить следующий рабочий сценарий для команды';
const explanation = 'Начинайте с повторяющейся задачи, для которой можно проверить результат.';
const db = new pg.Pool({ connectionString:process.env.DATABASE_URL });
const browser = await chromium.launch({ executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
const contexts = [];
const run = promisify(execFile);
async function author(...args) {
  const output = await run(process.execPath,['scripts/lesson.ts',...args]);
  return JSON.parse(output.stdout);
}

async function page() {
  const context = await browser.newContext({ baseURL:origin, viewport:{ width:1440,height:950 }, reducedMotion:'reduce', timezoneId:'America/Los_Angeles' });
  await context.route(/youtube(?:-nocookie)?\.com/, route => route.abort());
  contexts.push(context);
  return context.newPage();
}

async function open(target, path) {
  const response = await target.goto(path);
  assert.ok(response, `Missing response for ${path}`);
  return response;
}

async function lessonMaterial(page,kind) {
  const item=page.locator('.builder-material-list a[href$="?material='+kind+'"]');
  if (await item.count()) {
    await item.click();
    return;
  }
  const chooser=page.locator('#add-material');
  if (!await chooser.evaluate(node=>node.open)) await chooser.locator('summary').click();
  await chooser.locator('a[href$="?material='+kind+'"]').click();
}

async function shown(target, text, options = {}) {
  await target.getByText(text,options).filter({visible:true}).first().waitFor();
}

async function login(target,email,secret) {
  await open(target,'/login');
  await target.getByLabel('Email',{ exact:true }).fill(email);
  await target.getByLabel('Пароль',{ exact:true }).fill(secret);
  await target.getByRole('button',{ name:'Войти',exact:true }).click();
}

async function shot(target,name) {
  if (!demoDir) return;
  await mkdir(demoDir,{ recursive:true });
  await target.evaluate(() => document.fonts.ready);
  const path = `${demoDir}/${name}.png`;
  if (name === '03-mobile-quiz') {
    await target.locator('#quiz').screenshot({ path, animations:'disabled' });
  } else {
    await target.evaluate(() => window.scrollTo(0,0));
    await target.screenshot({ path, fullPage:name !== '04-quiz-result', animations:'disabled' });
  }
  await writeFile(`${demoDir}/${name}.html`, await target.content());
}

async function group(admin,name) {
  await open(admin,'/admin/groups');
  await admin.getByRole('button',{name:'Создать группу',exact:true}).click();
  await admin.getByLabel('Название группы').fill(name);
  await admin.getByRole('button',{ name:'Создать',exact:true }).click();
  await admin.getByRole('heading',{ name,exact:true }).waitFor();
  return new URL(admin.url()).pathname;
}

async function addMember(admin,name,email,consultations=0) {
  await admin.getByRole('button',{ name:'Добавить участника',exact:true }).click();
  assert.equal(await admin.getByLabel('Доступно консультаций').isVisible(),false);
  if (consultations) {
    await admin.getByRole('switch',{name:'Включить консультации'}).check();
    await admin.getByLabel('Доступно консультаций').fill(String(consultations));
  }
  await admin.getByLabel('Имя участника').fill(name);
  await admin.getByLabel('Email участника').fill(email);
  await admin.getByRole('button',{ name:'Добавить в группу',exact:true }).click();
  await shown(admin,email,{ exact:true });
}

async function openParticipant(admin,email) {
  const row=admin.locator('[data-participant]').filter({hasText:email});
  await row.locator('summary').click();
  await row.getByRole('link',{name:/Открыть карточку/}).click();
  await admin.getByRole('heading',{name:'Прогресс по курсам'}).waitFor();
}

async function assign(admin,id) {
  await admin.getByRole('button',{ name:'Назначить курс',exact:true }).click();
  await admin.getByLabel('Опубликованный курс').selectOption(id);
  await admin.getByRole('button',{ name:'Назначить',exact:true }).click();
  await shown(admin,'Доступ закрыт',{ exact:true });
  return admin.locator('input[name=assignment_id]').first().getAttribute('value');
}

async function activateAssignment(admin) {
  await admin.getByRole('button',{ name:'Открыть доступ',exact:true }).click();
  await shown(admin,'Доступ открыт',{ exact:true });
}

async function mailFor(email,count,subject) {
  let items = [];
  for (let attempt=0; attempt<35; attempt++) {
    const response = await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`);
    assert.ok(response.ok);
    items = (await response.json()).messages ?? [];
    if (subject) items = items.filter(item => item.Subject === subject);
    if (items.length >= count) break;
    await delay(500);
  }
  assert.equal(items.length,count,`unexpected number of messages for ${email}`);
  const raw = await (await fetch(`${mailpit}/api/v1/message/${items[0].ID}`)).json();
  const path = subject ? 'reset-password' : 'invite';
  const link = raw.Text.match(new RegExp(`https?://[^\\s]+/${path}\\?token=[A-Za-z0-9_-]+`))?.[0];
  assert.ok(link,`URL for ${path} is present in the test email`);
  assert.match(raw.HTML,subject ? /Установить новый пароль/ : /Активировать аккаунт/);
  return link;
}

async function activateStudent(student,url) {
  assert.equal((await open(student,url)).status(),200);
  await student.getByLabel('Новый пароль').fill(password);
  await student.getByRole('button',{ name:'Активировать аккаунт' }).click();
  await student.getByRole('heading',{ name:course,exact:true }).waitFor();
  await student.getByRole('heading',{name:'Программа курса',exact:true}).waitFor();
  assert.match(new URL(student.url()).pathname,/^\/courses\/[a-f0-9-]+$/);
}

async function replay(target,path,form) {
  return target.request.post(path,{ form,headers:{ origin },maxRedirects:0 });
}

try {
  const admin = await page();
  await open(admin,'/login');
  await admin.getByRole('heading',{ name:'Вход в кабинет',exact:true }).waitFor();
  const art = admin.locator('.access-art');
  assert.equal(await art.evaluate(el => getComputedStyle(el,'::before').animationName),'none');
  await admin.emulateMedia({ reducedMotion:'no-preference' });
  assert.equal(await art.evaluate(el => getComputedStyle(el,'::before').animationName),'access-art-turn');
  assert.equal(await art.locator('button,input').count(),0);
  assert.equal(await art.evaluate(el => getComputedStyle(el,'::before').animationPlayState),'running');
  await admin.emulateMedia({ reducedMotion:'reduce' });
  await admin.evaluate(() => document.fonts.ready);
  assert.match(await admin.getByLabel('Email',{ exact:true }).evaluate(el => getComputedStyle(el).fontFamily),/Manrope/);
  await shot(admin,'00-login');
  for (const width of [1024,760,390,320]) {
    await admin.setViewportSize({ width,height:850 });
    assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),true,`login overflow at ${width}px`);
  }
  await admin.setViewportSize({ width:390,height:850 });
  await shot(admin,'00-login-mobile');
  const remember = admin.getByRole('checkbox',{ name:'Запомнить меня' });
  await remember.press('Space');
  assert.equal(await remember.isChecked(),true);
  assert.equal(await admin.getByRole('link',{ name:'Забыли пароль?' }).getAttribute('href'),'/forgot-password');

  const unknownEmail = `absent+${unique}@practico.test`;
  await admin.getByLabel('Email',{ exact:true }).fill(unknownEmail);
  const passwordField = admin.getByLabel('Пароль',{ exact:true });
  await passwordField.fill('An-incorrect-password');
  await admin.getByRole('button',{ name:'Показать пароль',exact:true }).press('Enter');
  assert.equal(await passwordField.getAttribute('type'),'text');
  assert.equal(await passwordField.inputValue(),'An-incorrect-password');
  await admin.getByRole('button',{ name:'Скрыть пароль',exact:true }).click();
  assert.equal(await passwordField.getAttribute('type'),'password');
  await admin.getByRole('button',{ name:'Войти',exact:true }).click();
  await admin.getByRole('alert').waitFor();
  assert.equal(await admin.getByLabel('Email',{ exact:true }).inputValue(),unknownEmail);
  assert.equal(await admin.getByLabel('Пароль',{ exact:true }).inputValue(),'');
  assert.equal(await remember.isChecked(),true);
  await admin.setViewportSize({ width:1440,height:950 });
  await login(admin,adminEmail,adminPassword);
  await admin.getByRole('heading',{ name:'Группы',exact:true }).waitFor();
  const groupA = await group(admin,`Поток А · ${unique}`);
  const groupB = await group(admin,`Поток Б · ${unique}`);
  const groupId = groupA.split('/').at(-1);
  const saved = await db.query('SELECT timezone FROM groups WHERE id=$1',[groupId]);
  assert.equal(saved.rows[0].timezone,'Europe/Moscow');
  // Older groups may still carry their original timezone in the database.
  await db.query("UPDATE groups SET timezone='Asia/Jerusalem' WHERE id=$1",[groupId]);


  await admin.getByRole('link',{ name:'Курсы',exact:true }).click();
  await admin.getByRole('link',{name:'Новый курс',exact:true}).click();
  await admin.getByLabel('Название курса').fill(course);
  await admin.getByLabel('Описание').fill('Практический курс: выбор сценария, постановка задачи и проверка результата.');
  await admin.getByRole('button',{ name:'Создать курс',exact:true }).click();
  await admin.getByRole('heading',{ name:course,exact:true }).waitFor();
  const coursePath = new URL(admin.url()).pathname;
  const courseId = coursePath.split('/').at(-1);

  await admin.getByRole('button',{ name:'Опубликовать курс',exact:true }).click();
  await admin.getByRole('alert').getByText('Опубликуйте хотя бы один урок перед публикацией курса.').waitFor();
  await admin.getByRole('link',{ name:'Добавить урок',exact:true }).click();
  await admin.getByLabel('Название урока').fill(lesson);
  await admin.getByRole('button',{name:'Создать урок'}).click();
  await admin.getByRole('link',{name:lesson,exact:true}).click();
  await admin.getByRole('heading',{name:'Содержание урока'}).waitFor();
  await lessonMaterial(admin,'video');
  await admin.getByLabel('Ссылка на YouTube').fill('https://example.test/video');
  await admin.getByRole('button',{name:'Сохранить материал',exact:true}).click();
  await admin.getByRole('alert').getByText('Вставьте ссылку на видео YouTube.').waitFor();
  assert.equal(await admin.getByLabel('Ссылка на YouTube').inputValue(),'https://example.test/video');
  await admin.getByLabel('Ссылка на YouTube').fill('https://youtu.be/aircAruvnKk');
  await admin.getByRole('button',{name:'Сохранить материал',exact:true}).click();
  await lessonMaterial(admin,'notes');
  await admin.getByLabel('Конспект (Markdown)',{ exact:true }).fill(
    '## Выбор задачи\n\nОпишите входные данные, ожидаемый результат и способ его проверить.\n\n'
    + '| Шаг | Действие |\n| --- | --- |\n| 1 | Выбрать повторяющуюся операцию |\n'
    + '| 2 | Проверить ответ на нескольких примерах |',
  );
  await admin.getByRole('button',{name:'Сохранить материал',exact:true}).click();
  await lessonMaterial(admin,'quiz');
  await admin.locator('astro-island:not([ssr])').waitFor({ state:'attached' });
  const q1 = admin.getByRole('group',{ name:'Вопрос 1',exact:true });
  await q1.getByLabel('Формулировка').fill('С какой задачи начать работу?');
  await q1.getByLabel('Вариант 1',{ exact:true }).fill('С повторяющейся задачи с проверяемым результатом');
  await q1.getByLabel('Вариант 2',{ exact:true }).fill('С любой задачи без критериев');
  await q1.getByLabel('Правильный ответ').selectOption('0');
  await q1.getByLabel('Пояснение после сдачи').fill(explanation);
  await admin.getByRole('button',{ name:'Добавить вопрос',exact:true }).click();
  const q2 = admin.getByRole('group',{ name:'Вопрос 2',exact:true });
  await q2.getByLabel('Формулировка').fill('Как проверить первый ответ?');
  await q2.getByLabel('Вариант 1',{ exact:true }).fill('Принять без проверки');
  await q2.getByLabel('Вариант 2',{ exact:true }).fill('Сверить с критериями на нескольких примерах');
  await q2.getByLabel('Правильный ответ').selectOption('1');
  await admin.getByRole('button',{name:'Сохранить материал',exact:true}).click();
  await admin.getByRole('button',{ name:'Опубликовать урок',exact:true }).click();
  await shown(admin,lesson,{ exact:true });

  await admin.getByRole('link',{ name:'Добавить урок',exact:true }).click();
  await admin.getByLabel('Название урока').fill(secondLesson);
  await admin.getByRole('button',{name:'Создать урок'}).click();
  await shown(admin,'Урок создан.',{exact:true});
  await admin.getByRole('link',{name:secondLesson,exact:true}).click();
  await admin.setViewportSize({width:320,height:820});
  assert.equal(await admin.locator('html').evaluate(el=>el.scrollWidth),320);
  await shot(admin,'lesson-builder-mobile');
  await admin.setViewportSize({width:1440,height:950});
  await lessonMaterial(admin,'notes');
  await admin.getByLabel('Конспект (Markdown)').fill('Черновой план');
  await admin.getByRole('button',{name:'Сохранить материал'}).click();
  await lessonMaterial(admin,'notes');
  await admin.getByRole('link',{name:'Удалить материал'}).click();
  await admin.getByRole('button',{name:'Удалить из черновика'}).click();
  assert.equal(await admin.locator('.builder-material-list a[href$="material=notes"]').count(),0);
  const draftPath = new URL(admin.url()).pathname;
  assert.match(draftPath,/\/lessons\/[a-f0-9-]{36}$/);
  await open(admin,coursePath);
  await shot(admin,'course-builder-program');
  const draftRow = admin.getByRole('listitem').filter({ hasText:secondLesson });
  await draftRow.getByText('Черновик',{ exact:true }).waitFor();
  await draftRow.getByRole('link',{ name:secondLesson,exact:true }).click();
  await admin.getByRole('heading',{name:secondLesson,exact:true}).waitFor();
  await admin.getByRole('button',{ name:'Опубликовать урок',exact:true }).click();
  await shown(admin,secondLesson,{ exact:true });
  await admin.getByRole('button',{ name:'Опубликовать курс',exact:true }).click();
  await shown(admin,'Курс опубликован. Все сохраненные правки уроков доступны по правилам открытия групп.',{ exact:true });

  await open(admin,groupA);
  const assignmentA = await assign(admin,courseId);
  await addMember(admin,'Анна Соколова',emailA,1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM email_outbox WHERE assignment_id=$1',[assignmentA])).rows[0].n,0);
  const secondId = draftPath.split('/').at(-1);
  await open(admin,coursePath);
  await admin.getByRole('link',{ name:'Календарь',exact:true }).click();
  // Existing installations can contain future releases. They carry no access or meeting semantics.
  const oldRelease = "INSERT INTO lesson_releases(assignment_id,lesson_id,course_id,opens_at) VALUES ($1,$2,$3,now()+interval '1 year')";
  await db.query(oldRelease,[assignmentA,secondId,courseId]);
  const calendarAdminPath = new URL(admin.url()).pathname;
  const {rows:[freeDay]} = await db.query(
    `SELECT to_char(day,'YYYY-MM-DD') AS day FROM generate_series(current_date+3,current_date+368,interval '1 day') day
     WHERE NOT EXISTS (SELECT 1 FROM consultation_slots WHERE closed_at IS NULL
       AND starts_at < ((day::date+1)::timestamp AT TIME ZONE 'Europe/Moscow')
       AND ends_at > (day::date::timestamp AT TIME ZONE 'Europe/Moscow')) ORDER BY day LIMIT 1`,
  );
  const meetingDay = freeDay.day;
  const slotStart = meetingDay+'T14:15';
  const slotZoom = 'https://zoom.us/test';
  await admin.getByRole('heading',{name:'Предстоящие занятия'}).waitFor();
  assert.equal(await admin.getByLabel('Название встречи').count(),0);
  const scheduleTabs = admin.getByRole('navigation',{name:'Раздел календаря'});
  await scheduleTabs.getByRole('link',{name:'Консультации'}).click();
  await admin.locator('summary').filter({hasText:'Комната Zoom'}).click();
  const roomField = admin.getByLabel('Постоянная ссылка Zoom',{exact:true});
  await roomField.fill('https://example.test/invalid');
  await admin.getByRole('button',{name:'Сохранить ссылку'}).click();
  await shown(admin,'Вставьте ссылку для участника из приглашения Zoom.',{exact:true});
  await roomField.fill(slotZoom);
  await admin.getByRole('button',{name:'Сохранить ссылку'}).click();
  await shown(admin,'Настройки Zoom сохранены.',{exact:true});
  await admin.locator('summary').filter({hasText:'Комната Zoom'}).click();
  assert.equal(await roomField.inputValue(),slotZoom);
  await admin.getByRole('link',{name:'Открыть время для записи'}).click();
  const window = admin.getByRole('group',{name:'Интервал 1',exact:true});
  await window.getByLabel('Дата',{exact:true}).fill(meetingDay);
  await window.getByLabel('С',{exact:true}).fill('14:15');
  await window.getByLabel('До',{exact:true}).fill('15:25');
  await admin.getByRole('button',{name:'Еще интервал'}).click();
  const evening = admin.getByRole('group',{name:'Интервал 2',exact:true});
  await evening.getByLabel('С',{exact:true}).fill('17:00');
  await evening.getByLabel('До',{exact:true}).fill('17:30');
  await admin.getByLabel('Длительность консультации').fill('15');
  await shown(admin,'Слотов для записи: 6',{exact:true});
  await admin.getByRole('button',{name:'Еще интервал'}).click();
  await admin.getByRole('button',{name:'Удалить интервал 3'}).click();
  await admin.getByLabel('Длительность консультации').fill('30');
  await shown(admin,'Слотов для записи: 3',{exact:true});
  await shown(admin,'Вне записи останется 10 мин.',{exact:true});
  await admin.setViewportSize({width:320,height:800});
  assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth),320);
  await admin.setViewportSize({width:1440,height:950});
  await shot(admin,'11a-availability-preview');
  await admin.getByRole('button',{name:'Открыть запись',exact:true}).click();
  await shown(admin,'Открыто слотов для записи: 3.',{exact:true});
  await shown(admin,'14:45 – 15:15 МСК',{exact:true});
  await shown(admin,'17:00 – 17:30 МСК',{exact:true});
  await admin.getByRole('link',{name:'Открыть время для записи'}).click();
  await window.getByLabel('Дата',{exact:true}).fill(meetingDay);
  await window.getByLabel('С',{exact:true}).fill('13:45');
  await window.getByLabel('До',{exact:true}).fill('14:45');
  await admin.getByRole('button',{name:'Открыть запись',exact:true}).click();
  await admin.getByRole('alert').filter({hasText:'Часть времени уже занята'}).waitFor();
  assert.equal(await window.getByLabel('С',{exact:true}).inputValue(),'13:45');
  assert.equal((await db.query('SELECT count(*)::int AS count FROM consultation_slots s JOIN course_assignments a ON a.group_id=s.group_id WHERE a.id=$1',[assignmentA])).rows[0].count,3);
  await scheduleTabs.getByRole('link',{name:'Занятия'}).click();
  await admin.locator('summary').filter({hasText:'Занятия по урокам'}).click();
  const linked = admin.getByRole('link',{ name:`Назначить занятие к уроку ${lesson}`,exact:true });
  await linked.click();
  const firstLessonId = await admin.getByLabel('Связанный урок').inputValue();
  assert.match(firstLessonId,/^[a-f0-9-]{36}$/);
  assert.equal(await admin.getByLabel('Название встречи').inputValue(),lesson);
  const roundtable = 'Практический разбор в Zoom';
  const zoom = 'https://us02web.zoom.us/j/12345678901?pwd=demo';
  await admin.getByLabel('Название встречи').fill(roundtable);
  await admin.getByLabel('Начало (МСК)',{ exact:true }).fill(`${meetingDay}T18:00`);
  await admin.getByLabel('Окончание (МСК)',{ exact:true }).fill(`${meetingDay}T17:00`);
  await admin.getByLabel('Ссылка для подключения',{exact:true}).fill('https://zoom.us.example.test/j/12345678901');
  await admin.getByRole('button',{ name:'Добавить встречу' }).click();
  await shown(admin,'Окончание должно быть позже начала.',{ exact:true });
  await admin.getByLabel('Окончание (МСК)',{ exact:true }).fill(`${meetingDay}T19:00`);
  await admin.getByRole('button',{ name:'Добавить встречу' }).click();
  await shown(admin,'Вставьте ссылку для участника из приглашения Zoom.',{ exact:true });
  await admin.getByLabel('Ссылка для подключения',{exact:true}).fill(zoom);
  await admin.getByRole('button',{ name:'Добавить встречу' }).click();
  await shown(admin,'Встреча сохранена.',{ exact:true });
  assert.equal((await replay(admin,calendarAdminPath,{
    action:'save',assignment_id:assignmentA,lesson_id:randomUUID(),title:'Урок другого курса',
    starts_at:`${meetingDay}T20:00`,ends_at:`${meetingDay}T21:00`,zoom_url:zoom,
  })).status(),400);
  await admin.getByRole('link',{ name:'Изменить',exact:true }).click();
  assert.equal(await admin.getByLabel('Связанный урок').inputValue(),firstLessonId);
  assert.equal(await admin.getByLabel('Начало (МСК)',{exact:true}).inputValue(),meetingDay+'T18:00');
  await admin.getByLabel('Окончание (МСК)',{ exact:true }).fill(`${meetingDay}T19:30`);
  await admin.getByRole('button',{ name:'Сохранить изменения' }).click();
  await shown(admin,'18:00 – 19:30 МСК',{ exact:false });
  await admin.getByRole('link',{name:'Назначить занятие',exact:true}).click();
  await admin.getByLabel('Название встречи').fill('Отмененная встреча');
  await admin.getByLabel('Начало (МСК)',{ exact:true }).fill(`${meetingDay}T20:00`);
  await admin.getByLabel('Окончание (МСК)',{ exact:true }).fill(`${meetingDay}T21:00`);
  await admin.getByRole('button',{ name:'Добавить встречу' }).click();
  const cancelled = admin.getByRole('listitem').filter({ hasText:'Отмененная встреча' });
  await cancelled.getByRole('button',{ name:'Отменить встречу' }).click();
  await shown(admin,'Встреча отменена.',{ exact:true });
  await shot(admin,'11-admin-calendar');

  await open(admin,groupA);
  await activateAssignment(admin);
  assert.equal((await replay(admin,groupA,{ action:'activate',assignment_id:assignmentA })).status(),303);
  assert.equal((await replay(admin,groupA,{ action:'assign',course_id:courseId })).status(),303);
  const linkA = await mailFor(emailA,1);
  await open(admin,groupA);
  await admin.locator('[data-participant]').filter({hasText:emailA}).locator('summary').press('Enter');
  await shown(admin,'Передано почтовому серверу',{ exact:true });
  await shot(admin,'01-admin-invitation');
  console.log('PASS admin: two groups, course, lesson validation, publication, assignment and one Mailpit invitation');

  const student = await page();
  assert.equal((await open(student,linkA)).status(),200);
  await shown(student,emailA,{ exact:true });
  assert.equal((await open(student,linkA)).status(),200);
  await activateStudent(student,linkA);
  assert.match(student.url(),new RegExp(`/courses/${assignmentA}$`));
  const programA = `/courses/${assignmentA}`;
  await shown(student,'Пройдено 0 из 2 уроков',{ exact:true });
  const courseProgress = student.getByRole('progressbar',{name:'Мой прогресс',exact:true});
  assert.equal(await courseProgress.evaluate(bar=>bar.position),0);
  const secondPath = programA+'/lessons/'+secondId;
  const emptyRow = student.locator('#outline-'+secondId);
  const firstRow = student.locator('#outline-'+firstLessonId);
  const lessonsList = student.getByRole('list',{name:'Уроки курса'});
  assert.equal(await lessonsList.locator('details[open]').count(),0);
  for (const row of [firstRow,emptyRow]) {
    assert.ok(await row.getByText('Не начат',{exact:true}).isVisible());
    assert.equal(await row.locator('progress').evaluate(bar => bar.position),0);
    assert.equal(await row.getByRole('list').count(),0);
  }
  await student.setViewportSize({width:320,height:800});
  const toggle = emptyRow.locator('summary');
  await toggle.press('Enter');
  assert.equal(await student.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),true);
  await emptyRow.getByRole('list',{name:'Разделы урока 2'}).waitFor();
  assert.equal(await emptyRow.getByText('Будет позже',{exact:true}).count(),3);
  await toggle.press('Space');
  assert.equal(await emptyRow.getByRole('list').count(),0);
  await student.setViewportSize({width:1440,height:950});
  await toggle.click();
  await emptyRow.getByRole('link',{name:new RegExp(secondLesson)}).click();
  assert.equal(new URL(student.url()).pathname,secondPath);
  for (const section of ['Видео','Конспект','Квиз']) {
    await student.getByRole('navigation',{name:'Разделы урока'}).getByRole('link',{name:new RegExp(section)}).click();
    await student.locator('.material-placeholder').getByRole('heading',{name:section}).waitFor();
    await student.locator('.material-placeholder').getByText('Будет позже',{exact:true}).waitFor();
    assert.equal(await student.getByRole('button',{name:/Отметить|Сдать квиз/}).count(),0);
  }
  for (const width of [768,320]) {
    await student.setViewportSize({width,height:800});
    const mobile = width === 320;
    if (mobile) await student.getByRole('button',{name:'Открыть навигацию'}).click();
    const navigation = student.locator(mobile ? '#study-menu' : '.study-sidebar');
    const pendingRows = navigation.locator('.current-lesson .nav-materials a');
    await pendingRows.first().waitFor();
    await student.evaluate(()=>document.fonts.ready);
    assert.deepEqual(await pendingRows.locator('small').allTextContents(),Array(3).fill('Будет позже'));
    for (const row of await pendingRows.all()) {
      assert.ok(await row.evaluate(link=>{
        const name = link.querySelector('.resource-name').getBoundingClientRect();
        const status = link.querySelector('small').getBoundingClientRect();
        const bounds = link.getBoundingClientRect();
        return name.left >= bounds.left && name.right < status.left && status.right <= bounds.right
          && Math.abs((name.top + name.bottom) / 2 - (status.top + status.bottom) / 2) < 1;
      }),`Label and status should fit on one line at ${width}px`);
    }
    if (mobile) await navigation.getByRole('button',{name:'Закрыть навигацию'}).click();
  }
  await student.setViewportSize({width:1440,height:950});
  assert.equal((await replay(student,secondPath,{action:'complete'})).status(),404);
  assert.equal(await student.locator('.lesson-meeting').count(),0);
  await open(admin,draftPath);
  await lessonMaterial(admin,'notes');
  await admin.getByLabel('Конспект (Markdown)',{exact:true}).fill('## Подготовка к занятию\n\nМатериалы второго урока.');
  await admin.getByRole('button',{name:'Сохранить материал',exact:true}).click();
  await admin.getByRole('button',{name:'Опубликовать редакцию',exact:true}).click();
  await shown(admin,secondLesson,{exact:true});
  await open(student,secondPath);
  await student.getByRole('heading',{name:'Подготовка к занятию'}).waitFor();
  assert.equal(await student.getByRole('navigation',{name:'Разделы урока'}).getByText('Будет позже',{exact:true}).count(),2);
  await student.setViewportSize({width:320,height:800});
  for (const [label,pressed] of [['Отметить материал пройденным','false'],['Пройдено','true']]) {
    const mark = student.getByRole('button',{name:label,exact:true});
    assert.equal(await mark.getAttribute('aria-pressed'),pressed);
    await mark.hover();
    assert.equal(await mark.getAttribute('title'),null);
    assert.ok(await mark.evaluate(button => {
      const bounds = button.getBoundingClientRect();
      const box = button.firstElementChild.getBoundingClientRect();
      const text = button.lastElementChild.getBoundingClientRect();
      return box.left > bounds.left && box.right < text.left && text.right < bounds.right
        && bounds.right <= document.documentElement.clientWidth;
    }));
    await mark.press('Space');
  }
  await student.getByRole('button',{name:'Отметить материал пройденным',exact:true}).waitFor();
  await student.setViewportSize({width:1440,height:950});
  await open(student,programA);
  await firstRow.locator('summary').click();
  const noteMark = student.getByRole('button',{ name:'Конспект пройден · урок 1',exact:true });
  await noteMark.click();
  assert.equal(await noteMark.getAttribute('aria-pressed'),'true');
  assert.ok(await firstRow.getByText('В процессе',{exact:true}).isVisible());
  assert.ok(await firstRow.getByText('33%',{exact:true}).isVisible());
  assert.equal(await firstRow.locator('progress').getAttribute('value'),'33');
  assert.equal(await lessonsList.locator('details[open]').count(),1);
  await noteMark.click();
  assert.equal(await noteMark.getAttribute('aria-pressed'),'false');
  await student.reload();
  assert.equal(await noteMark.getAttribute('aria-pressed'),'false');
  await student.getByRole('button',{name:'Видео пройден · урок 1'}).click();
  await shown(student,'Пройдено 0 из 2 уроков',{exact:true});
  await firstRow.locator('summary').click();
  assert.equal(await lessonsList.locator('details[open]').count(),0);
  await shot(student,'02-program');
  if (demoDir) await student.locator('.program-panel').screenshot({path:join(demoDir,'lesson-progress.png')});
  await open(student,'/courses');
  await student.getByRole('heading',{ name:course,level:1,exact:true }).waitFor();
  assert.equal(new URL(student.url()).pathname,programA);
  assert.equal(await student.getByText('Мои курсы',{exact:true}).count(),0);
  assert.equal(await student.getByText(`Поток А · ${unique}`).count(),0);
  const sidebar = student.locator('.study-sidebar');
  const programBranch = sidebar.locator('.study-destinations > li').last();
  const programLink = programBranch.getByRole('link',{name:'Программа',exact:true});
  const programToggle = programBranch.locator('.program-toggle');
  const outline = programBranch.getByRole('list',{name:'Содержание курса'});
  assert.equal(await programLink.getAttribute('href'),programA);
  await outline.waitFor();
  await programToggle.press('Space');
  assert.equal(await outline.isVisible(),false);
  assert.equal(new URL(student.url()).pathname,programA);
  await programToggle.click();
  await outline.waitFor();
  assert.equal(await outline.locator(':scope > li').count(),2);
  assert.equal(await sidebar.getByRole('link',{name:'Программа',exact:true}).getAttribute('aria-current'),'page');
  const scheduled = student.locator('#outline-'+firstLessonId+' .lesson-schedule');
  assert.equal(await scheduled.locator('time').count(),1);
  const classStart = new Date(await scheduled.locator('time').getAttribute('datetime'));
  assert.equal(classStart.toISOString(),new Date(meetingDay+'T18:00:00+03:00').toISOString());
  await scheduled.getByRole('link',{name:/18:00 – 19:30 МСК/}).click();
  await student.locator('#event-details').getByRole('heading',{name:roundtable,exact:true}).waitFor();
  const workshopUrl = new URL(student.url()).pathname;
  assert.match(workshopUrl,/\/workshops\/[a-f0-9-]+$/);
  assert.equal(await sidebar.locator('.nav-materials [aria-current="page"]').getAttribute('href'),workshopUrl);
  assert.equal(await student.locator('.month-panel').count(),0);
  await open(student,programA);
  await emptyRow.locator('summary').click();
  await emptyRow.getByText('Дата занятия пока не назначена',{exact:true}).waitFor();

  const firstOutline = outline.locator(':scope > li').first();
  const secondOutline = outline.locator(':scope > li').nth(1);
  await secondOutline.locator('summary').click();
  await firstOutline.getByRole('link',{name:'Конспект',exact:true}).click();
  await student.getByRole('heading',{name:'Конспект',exact:true}).waitFor();
  assert.equal(await firstOutline.locator('.outline-lesson').getAttribute('aria-current'),'location');
  assert.equal(await firstOutline.getByRole('link',{name:'Конспект',exact:true}).getAttribute('aria-current'),'page');
  assert.equal(await secondOutline.locator('details').getAttribute('open'),null);
  await secondOutline.locator('.outline-lesson').click();
  await student.getByRole('heading',{name:secondLesson,exact:true}).waitFor();
  assert.equal(await secondOutline.locator('.outline-lesson').getAttribute('aria-current'),'location');
  assert.equal(await secondOutline.getByRole('link',{name:'Конспект',exact:true}).getAttribute('aria-current'),'page');
  assert.equal(await firstOutline.locator('[aria-current]').count(),0);
  await student.reload();
  await secondOutline.locator('.nav-materials a[aria-current="page"]').waitFor();
  await student.setViewportSize({width:390,height:844});
  await student.getByRole('button',{name:'Открыть навигацию'}).press('Enter');
  const mobileMenu = student.locator('#study-menu');
  const mobileOutline = mobileMenu.getByRole('list',{name:'Содержание курса'});
  await mobileOutline.waitFor();
  await mobileMenu.locator('.program-toggle').click();
  assert.equal(await mobileOutline.isVisible(),false);
  await mobileMenu.locator('.program-toggle').press('Enter');
  await mobileOutline.waitFor();
  assert.equal(await mobileMenu.locator('.outline-lesson[aria-current]').getAttribute('href'),secondPath);
  await mobileMenu.getByRole('link',{name:'Календарь',exact:true}).waitFor();
  await mobileMenu.getByRole('link',{name:'Консультации',exact:true}).waitFor();
  await mobileMenu.locator('.nav-materials a[aria-current="page"]').waitFor();
  await mobileMenu.getByRole('button',{name:'Закрыть навигацию'}).press('Enter');
  assert.equal(await mobileMenu.isVisible(),false);
  await student.setViewportSize({width:1440,height:950});
  const primary = sidebar.locator('.study-destinations');
  const assistantLink = primary.getByRole('link',{name:'AI-помощник',exact:true});
  const calendarLink = primary.getByRole('link',{name:'Календарь',exact:true});
  await assistantLink.click();
  assert.equal(await outline.isVisible(),false);
  await programToggle.click();
  await outline.getByRole('link',{name:'Конспект',exact:true}).first().waitFor();
  await calendarLink.hover();
  assert.equal(await primary.locator(':scope > li > .study-link[aria-current]').count(),1);
  assert.equal(await assistantLink.getAttribute('aria-current'),'page');
  const background = link => link.evaluate(element=>getComputedStyle(element).backgroundColor);
  assert.notEqual(await background(calendarLink),await background(assistantLink));
  await calendarLink.click();
  assert.equal(await primary.locator(':scope > li > .study-link[aria-current]').count(),1);
  assert.equal(await calendarLink.getAttribute('aria-current'),'page');
  assert.equal(await outline.isVisible(),false);
  await programToggle.click();
  await outline.locator('.outline-lesson').first().click();
  await student.getByRole('heading',{name:lesson,exact:true}).waitFor();
  await programLink.click();
  assert.equal(new URL(student.url()).pathname,programA);
  console.log('PASS program: nested lesson navigation, independent disclosure and direct program entry on desktop and mobile');
  const consultationPath = `${programA}/consultations`;
  await student.locator('.study-sidebar').getByRole('link',{name:'Консультации',exact:true}).click();
  await shown(student,'Доступно 1 из 1',{exact:true});
  const book = student.getByRole('link',{name:'Записаться',exact:true});
  const confirmBooking = student.getByRole('button',{name:'Подтвердить запись',exact:true});
  const afternoon = student.getByRole('radio',{name:/14:15.*14:45/});
  const {rows:extraDays} = await db.query(
    `SELECT to_char(day,'YYYY-MM-DD') AS day FROM generate_series(
       date_trunc('month',$1::date)+interval '1 month',date_trunc('month',$1::date)+interval '2 months - 1 day',interval '1 day') day
     WHERE NOT EXISTS (SELECT FROM consultation_slots WHERE closed_at IS NULL
       AND starts_at < ((day::date+1)::timestamp AT TIME ZONE 'Europe/Moscow')
       AND ends_at > (day::date::timestamp AT TIME ZONE 'Europe/Moscow')) ORDER BY day LIMIT 2`,[meetingDay]);
  assert.equal(extraDays.length,2);
  const [shortDay, denseDay] = extraDays.map(row => row.day);
  assert.equal((await replay(admin,calendarAdminPath,{action:'add-slot',assignment_id:assignmentA,
    slot_start:shortDay+'T11:00',slot_end:shortDay+'T11:20'})).status(),303);
  assert.equal((await replay(admin,calendarAdminPath,{action:'add-availability',assignment_id:assignmentA,
    window_date:denseDay,window_from:'10:40',window_until:'18:40',duration:'10'})).status(),303);
  await book.click();
  assert.equal(await student.getByRole('radio').count(),3);
  assert.equal(await afternoon.isChecked(),false);
  await confirmBooking.click();
  assert.equal(await afternoon.evaluate(el => el.validity.valueMissing),true);
  await afternoon.check();
  const calendar = student.locator('.picker-calendar');
  await calendar.getByRole('link',{name:'Следующий месяц со слотами'}).press('Enter');
  assert.equal(await student.getByRole('radio').count(),1);
  assert.equal(await student.getByRole('radio').isChecked(),false);
  await student.getByRole('radio',{name:'11:00 – 11:20 МСК'}).check();
  await calendar.locator(`a.picker-day[href*="day=${denseDay}"]`).press('Enter');
  assert.equal(await student.getByRole('radio',{checked:true}).count(),0);
  await student.reload();
  assert.match(await calendar.locator('[aria-current=true]').getAttribute('href'),new RegExp(denseDay));
  assert.equal(await student.getByRole('radio').count(),48);
  await student.getByRole('radio',{name:'11:10 – 11:20 МСК'}).check();
  await shot(student,'13a-consultation-calendar');
  await student.setViewportSize({width:320,height:800});
  const times = student.locator('.slot-options');
  assert.ok(await times.evaluate(el=>el.scrollHeight>el.clientHeight));
  await student.getByRole('radio',{name:'18:30 – 18:40 МСК'}).check();
  await student.getByRole('status').filter({hasText:'18:30 – 18:40 МСК'}).waitFor();
  assert.equal(await student.evaluate(()=>document.documentElement.scrollWidth),320);
  await shot(student,'13b-consultation-calendar-mobile');
  await student.setViewportSize({width:1440,height:950});
  await calendar.getByRole('link',{name:'Предыдущий месяц со слотами'}).click();
  assert.equal(await afternoon.isChecked(),false);
  await afternoon.check();
  await db.query(`UPDATE consultation_slots s SET closed_at=now() FROM course_assignments a
    WHERE a.id=$1 AND s.group_id=a.group_id AND (s.starts_at AT TIME ZONE 'Europe/Moscow')::date=ANY($2::date[])`,
  [assignmentA,[shortDay,denseDay]]);
  await student.getByRole('link',{name:'Отмена',exact:true}).click();
  await shown(student,'Доступно 1 из 1',{exact:true});
  await book.click();
  await afternoon.check();
  const bookForm = await confirmBooking.locator('xpath=ancestor::form').evaluate(el => Object.fromEntries(new FormData(el)));
  await confirmBooking.click();
  await shown(student,'Доступно 0 из 1',{exact:true});
  assert.equal(await student.getByRole('link',{name:'Открыть Zoom'}).getAttribute('href'),slotZoom);
  const receipt = student.locator('#my-bookings .just-booked');
  assert.equal(await receipt.getByRole('status').innerText(),'Вы записаны на консультацию');
  await receipt.getByText(/14:15 – 14:45 МСК/).waitFor();
  assert.equal(await receipt.locator('time').getAttribute('datetime'),new Date(slotStart+':00+03:00').toISOString());
  const actualBooked = new URL(student.url()).searchParams.get('booked');
  const retryBooking = await replay(student,consultationPath,bookForm);
  assert.equal(new URL(retryBooking.headers().location,origin).searchParams.get('booked'),actualBooked);
  assert.equal(retryBooking.status(),303);
  await open(admin,calendarAdminPath+'?assignment='+assignmentA+'&view=consultations');
  for (const time of ['14:45 – 15:15 МСК','17:00 – 17:30 МСК']) {
    await admin.getByRole('listitem').filter({hasText:time}).getByRole('button',{name:'Закрыть время'}).click();
  }
  await admin.locator('summary').filter({hasText:'Комната Zoom'}).click();
  const updatedRoom = 'https://zoom.us/my/practico-local-room';
  await roomField.fill(updatedRoom);
  await admin.getByRole('button',{name:'Сохранить ссылку'}).click();
  await student.reload();
  assert.equal(await receipt.getByRole('link',{name:'Открыть Zoom'}).getAttribute('href'),updatedRoom);
  await open(admin,groupA);
  await openParticipant(admin,emailA);
  const participantUrl = admin.url();
  const setAllowance = limit => replay(admin,participantUrl,{action:'allowance',consultation_limit:String(limit)});
  assert.equal((await setAllowance(0)).status(),303);
  const calendarMonthUrl = programA+'/calendar?month='+meetingDay.slice(0,7);
  await open(student,calendarMonthUrl);
  assert.equal(await student.locator(`a[href="${consultationPath}"]`).count(),0);
  assert.equal(await student.getByRole('link',{name:'Индивидуальная консультация',exact:true}).count(),0);
  await student.locator('.agenda-panel').getByRole('link',{name:roundtable,exact:true}).waitFor();
  assert.equal((await student.request.get(consultationPath+'?choose=1')).status(),404);
  assert.equal((await replay(student,consultationPath,{action:'confirm-cancel',booking_id:actualBooked})).status(),404);
  assert.equal((await setAllowance(1)).status(),303);
  await open(student,consultationPath+'?booked='+actualBooked);
  await shown(student,'Доступно 0 из 1',{exact:true});
  await sidebar.getByRole('link',{name:'Консультации',exact:true}).waitFor();
  await shot(student,'14-booking-confirmed');
  assert.equal(await student.getByRole('button',{name:'Отменить запись'}).count(),1);
  await open(student,`${programA}/calendar?month=${meetingDay.slice(0,7)}`);
  await student.setViewportSize({ width:390,height:844 });
  await student.getByRole('link',{name:/Занятий: 2/}).click();
  assert.match(student.url(),new RegExp('#day-'+meetingDay+'$'));
  const viewSwitch = student.getByRole('navigation',{name:'Вид расписания'});
  assert.equal(await viewSwitch.getByRole('link',{name:'Календарь'}).getAttribute('aria-current'),'page');
  await viewSwitch.getByRole('link',{name:'Список'}).press('Enter');
  assert.equal(await student.locator('.month-grid').count(),0);
  const bookingMonth = meetingDay.slice(0,7);
  assert.equal(new URL(student.url()).searchParams.get('month'),bookingMonth);
  assert.equal(await viewSwitch.getByRole('link',{name:'Список'}).getAttribute('aria-current'),'page');
  const dayList = student.locator('#day-'+meetingDay);
  assert.deepEqual(await dayList.locator('.agenda-event-link').allTextContents(),['Индивидуальная консультация',roundtable]);
  await student.getByRole('link',{name:'Следующий месяц'}).click();
  assert.notEqual(new URL(student.url()).searchParams.get('month'),bookingMonth);
  assert.equal(new URL(student.url()).searchParams.get('view'),'list');
  await student.getByText('В этом месяце занятий пока нет.',{exact:true}).waitFor();
  await student.getByRole('link',{name:'Предыдущий месяц'}).click();
  await student.reload();
  assert.equal(new URL(student.url()).searchParams.get('month'),bookingMonth);
  assert.equal(await student.locator('.month-grid').count(),0);
  await student.locator('.agenda-panel').getByRole('link',{name:'Индивидуальная консультация',exact:true}).click();
  await student.locator('#event-details').getByRole('heading',{name:'Индивидуальная консультация'}).waitFor();
  assert.equal(await student.locator('#event-details').getByRole('link',{name:'Открыть Zoom'}).getAttribute('href'),updatedRoom);
  assert.equal(new URL(student.url()).searchParams.get('view'),'list');
  await student.getByRole('link',{name:'К программе',exact:true}).click();
  assert.equal(new URL(student.url()).hash,'#day-'+meetingDay);
  assert.equal(await student.locator('.month-grid').count(),0);
  await viewSwitch.getByRole('link',{name:'Календарь'}).click();
  assert.equal(await student.locator('.month-grid').count(),1);
  assert.equal(new URL(student.url()).searchParams.get('month'),bookingMonth);
  await student.setViewportSize({ width:1440,height:950 });
  await open(student,consultationPath);
  await student.getByRole('button',{name:'Отменить запись'}).click();
  await student.getByRole('heading',{name:'Отменить запись на консультацию?'}).waitFor();
  await shown(student,'Доступно 0 из 1',{exact:true});
  await student.getByRole('link',{name:'Оставить запись'}).click();
  await shown(student,'Запланирована',{exact:true});
  await student.getByRole('button',{name:'Отменить запись'}).click();
  await shot(student,'15-confirm-cancel');
  await student.getByRole('button',{name:'Да, отменить',exact:true}).click();
  await shown(student,'Доступно 1 из 1',{exact:true});
  const myBookings = student.locator('#my-bookings');
  await myBookings.getByText('Записей пока нет.',{exact:true}).waitFor();
  assert.equal(await myBookings.getByRole('listitem').count(),0);
  assert.equal(await myBookings.getByText('Запись отменена.',{exact:true}).count(),0);
  await student.reload();
  assert.equal(await myBookings.getByRole('listitem').count(),0);
  await book.click();
  await afternoon.check();
  await confirmBooking.click();
  await shown(student,'Запланирована',{exact:true});
  assert.equal(await myBookings.getByRole('listitem').count(),1);
  await shot(student,'12-consultations');
  await open(admin,calendarAdminPath+'?assignment='+assignmentA+'&view=consultations');
  await admin.getByRole('link',{name:'Отменить консультацию'}).click();
  await admin.getByRole('button',{name:'Да, отменить',exact:true}).click();
  await shown(admin,'Время закрыто.',{exact:true});
  await open(student,consultationPath);
  await shown(student,'Доступно 1 из 1',{exact:true});
  await myBookings.getByText('Записей пока нет.',{exact:true}).waitFor();
  assert.equal(await myBookings.getByRole('listitem').count(),0);
  await open(admin,groupA);
  assert.equal(await admin.getByText('История консультаций',{exact:true}).count(),0);
  assert.equal(await book.count(),0);
  await open(student,programA);
  console.log('PASS consultations: group Zoom room, existing booking update, booking receipt, replay, keep or confirm cancellation, allowance and history');
  const calendarPath = `${programA}/calendar`;
  await student.getByRole('link',{ name:'Календарь курса',exact:true }).click();
  await student.getByRole('heading',{ name:'Календарь курса',exact:true }).waitFor();
  if (!student.url().includes('month=') && meetingDay.slice(0,7) !== new Date().toLocaleDateString('sv-SE',{ timeZone:'Europe/Moscow' }).slice(0,7)) {
    await student.getByRole('link',{ name:'К ближайшему занятию' }).click();
    assert.equal(new URL(student.url()).pathname,workshopUrl);
    await open(student,`${calendarPath}?month=${meetingDay.slice(0,7)}`);
  }
  await student.getByRole('heading',{name:'Программа',exact:true}).waitFor();
  await student.locator('.agenda-panel').getByRole('heading',{name:roundtable,exact:true}).waitFor();
  assert.equal(await student.getByText('Израиль',{exact:true}).count(),0);
  assert.equal(await student.getByText('Отмененная встреча',{ exact:true }).count(),0);
  assert.equal((await student.request.get(calendarAdminPath)).status(),404);
  await student.locator('.month-preview').getByRole('link',{name:roundtable,exact:true}).click();
  assert.equal(new URL(student.url()).pathname,workshopUrl);
  const details = student.locator('#event-details');
  await details.getByRole('heading',{name:roundtable,exact:true}).waitFor();
  await details.getByText(/18:00 – 19:30 МСК/).waitFor();
  const joinZoom = details.getByRole('link',{name:'Открыть Zoom'});
  assert.equal(await joinZoom.getAttribute('href'),zoom);
  assert.equal(await details.getByRole('link',{name:lesson,exact:true}).getAttribute('href'),`${programA}/lessons/${firstLessonId}`);
  await student.context().route(zoom, route => route.fulfill({body:'Local Zoom navigation check'}));
  const [zoomTab] = await Promise.all([student.waitForEvent('popup'),joinZoom.click()]);
  await zoomTab.waitForLoadState();
  assert.equal(zoomTab.url(),zoom);
  await zoomTab.close();
  await shot(student,'10-workshop');
  await student.setViewportSize({ width:320,height:800 });
  assert.equal(await student.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),true);
  await student.setViewportSize({ width:1440,height:950 });
  assert.equal(await student.getByText('Открытие урока',{exact:true}).count(),0);
  await open(student,programA);
  assert.equal((await student.request.get(linkA)).status(),404);
  assert.equal((await replay(student,'/invite',{ token:new URL(linkA).searchParams.get('token'),password })).status(),400);
  await student.getByRole('button',{ name:'Продолжить обучение' }).click();
  await student.getByRole('heading',{ name:lesson,exact:true }).waitFor();
  const lessonPath = new URL(student.url()).pathname;
  const lessonId = lessonPath.split('/').at(-1);
  await shown(student,'В процессе',{ exact:true });
  const lessonResponse = await student.request.get(lessonPath);
  const html = await lessonResponse.text();
  assert.equal(lessonResponse.headers()['cache-control'],'private, no-store');
  assert.doesNotMatch(html,/correctId|Пояснение после сдачи/);
  assert.ok(!html.includes(explanation));
  const views = student.getByRole('navigation',{ name:'Разделы урока',exact:true });
  assert.equal(await views.getByRole('link',{ name:'Видео',exact:true }).getAttribute('aria-current'),'page');
  assert.equal(await student.getByRole('heading',{ name:'Конспект',exact:true }).count(),0);
  assert.equal(await student.getByRole('heading',{ name:'Квиз урока',exact:true }).count(),0);
  const linkedWorkshop = student.getByRole('navigation',{name:'Воркшопы урока'}).getByRole('link',{name:/Воркшоп/});
  assert.equal(await linkedWorkshop.getAttribute('href'),workshopUrl);
  assert.equal(await sidebar.getByRole('link',{name:/Воркшоп/}).getAttribute('href'),workshopUrl);
  await shot(student,'09-lesson');
  await linkedWorkshop.click();
  const linkedMeeting = student.getByRole('region',{name:'Воркшоп',exact:true});
  await linkedMeeting.getByRole('heading',{name:roundtable,exact:true}).waitFor();
  assert.equal(await linkedMeeting.getByRole('link',{name:'Открыть Zoom'}).getAttribute('href'),zoom);
  const session = (await db.query('SELECT id,starts_at,ends_at FROM course_meetings WHERE assignment_id=$1 AND lesson_id=$2',[assignmentA,lessonId])).rows[0];
  try {
    await student.clock.install();
    await db.query("UPDATE course_meetings SET starts_at=now()-interval '15 minutes',ends_at=now()+interval '15 minutes' WHERE id=$1",[session.id]);
    await student.reload();
    const liveClass = student.getByRole('region',{name:'Воркшоп идет',exact:true});
    assert.equal(await liveClass.getByRole('link',{name:'Открыть Zoom'}).getAttribute('href'),zoom);
    await student.clock.fastForward(16*60*1000);
    await student.getByRole('region',{name:'Воркшоп завершен'}).waitFor();
    assert.equal(await student.getByRole('region',{name:'Воркшоп завершен'}).getByRole('link',{name:'Открыть Zoom'}).count(),0);
    await student.clock.setSystemTime(new Date());
    await db.query("UPDATE course_meetings SET ends_at=now()-interval '1 minute' WHERE id=$1",[session.id]);
    await student.reload();
    const ended = student.getByRole('region',{name:'Воркшоп завершен',exact:true});
    await ended.locator('time').waitFor();
    assert.equal(await ended.getByRole('link',{name:'Открыть Zoom'}).count(),0);
    await open(student,lessonPath);
    await student.getByRole('link',{name:'Смотреть видео'}).waitFor();
  } finally {
    await db.query('UPDATE course_meetings SET starts_at=$2,ends_at=$3 WHERE id=$1',[session.id,session.starts_at,session.ends_at]);
  }
  console.log('PASS lessons: title-only publication, three pending tabs, notes added later, legacy release ignored, live class join until its end and recording after it');
  await student.getByRole('link',{ name:'Смотреть видео',exact:true }).click();
  const player = student.locator('iframe[title^="Видео урока"]');
  await player.waitFor({ state:'visible' });
  assert.match(await player.getAttribute('src'),/^https:\/\/www\.youtube-nocookie\.com\/embed\//);
  assert.equal(await student.getByRole('link',{ name:'Открыть на YouTube' }).count(),0);
  await views.getByRole('link',{ name:'Конспект',exact:true }).press('Enter');
  await student.getByRole('table').waitFor();
  assert.equal(await views.getByRole('link',{ name:'Конспект',exact:true }).getAttribute('aria-current'),'page');
  assert.equal(await player.count(),0);
  await views.getByRole('link',{ name:'Квиз',exact:true }).click();
  await student.getByRole('heading',{ name:'Квиз урока',exact:true }).waitFor();
  assert.equal(await replay(student,lessonPath,{ action:'quiz',submission_id:'bad' }).then(r => r.status()),400);

  for (const width of [1440,1024,768,390,320]) {
    await student.setViewportSize({ width,height:950 });
    assert.equal(await student.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),true,`viewport ${width} has overflow`);
  }
  await student.setViewportSize({ width:390,height:844 });
  const mobileNav = student.getByRole('button',{name:'Открыть навигацию'});
  await mobileNav.focus();
  assert.equal(await mobileNav.evaluate(element => getComputedStyle(element).outlineStyle),'solid');
  await student.keyboard.press('Enter');
  await mobileMenu.locator('.nav-materials a[aria-current]').getByText('Квиз',{exact:true}).waitFor();
  await student.keyboard.press('Escape');

  const radio1 = student.getByRole('radio',{ name:'С повторяющейся задачи с проверяемым результатом',exact:true });
  await radio1.focus();
  await student.keyboard.press('Space');
  const radio2 = student.getByRole('radio',{ name:'Сверить с критериями на нескольких примерах',exact:true });
  await radio2.focus();
  await student.keyboard.press('Space');
  const form = await student.locator('#quiz form').evaluate(element => Object.fromEntries(new FormData(element)));
  assert.equal(Object.keys(form).filter(name => name.startsWith('answer-')).length,2);
  await shot(student,'03-mobile-quiz');
  const submit = student.getByRole('button',{ name:'Сдать квиз' });
  await submit.focus();
  await student.keyboard.press('Enter');
  await student.getByRole('heading',{ name:'Результат квиза',exact:true }).waitFor();
  const resultPath = new URL(student.url()).pathname + new URL(student.url()).search;
  const resultText = student.locator('#result').getByText('2 из 2',{ exact:true });
  await resultText.waitFor();
  await shown(student,explanation,{ exact:true });
  await student.setViewportSize({ width:1440,height:950 });
  await shot(student,'04-quiz-result');
  const retry = await replay(student,lessonPath,form);
  assert.equal(retry.status(),303);
  assert.equal(retry.headers().location,resultPath+'#result');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM quiz_attempts WHERE assignment_id=$1',[assignmentA])).rows[0].n,1);
  await open(admin,groupA);
  await openParticipant(admin,emailA);
  await shown(admin,'Последний результат: 2 из 2',{ exact:true });
  await shown(admin,'Аккаунт активирован',{ exact:true });
  await shot(admin,'05-admin-result');

  await student.getByRole('button',{ name:'Меню профиля',exact:true }).click();
  await student.getByRole('button',{ name:'Выйти из кабинета',exact:true }).click();
  await login(student,emailA,password);
  await student.getByRole('heading',{ name:course,level:1,exact:true }).waitFor();
  assert.equal(new URL(student.url()).pathname,programA);
  await shown(student,'Пройдено 1 из 2 уроков',{ exact:true });
  assert.equal(await courseProgress.evaluate(bar=>bar.position),0.5);
  assert.equal((await student.request.get(resultPath)).status(),200);
  console.log('PASS participant: single-use activation, mobile and keyboard quiz 2/2, idempotent submission, administrator result and progress after login');

  await open(admin,coursePath);
  await admin.getByRole('link',{ name:lesson,exact:true }).click();
  const editorPath = new URL(admin.url()).pathname;
  await lessonMaterial(admin,'notes');
  const editorToken = await admin.locator('[name=edit_token]').inputValue();
  const draftMarkdown = '## Проверка в редакции 2\n\n[Полезный источник](https://example.test/guide)\n\n'
    + '[Небезопасная ссылка](javascript:alert(1))\n\n<script id="test-preview-script">alert(1)</script>';
  await admin.getByLabel('Конспект (Markdown)',{ exact:true }).fill(draftMarkdown);
  const preview = admin.getByRole('region',{ name:'Предпросмотр конспекта',exact:true });
  await admin.getByRole('button',{ name:'Обновить предпросмотр',exact:true }).click();
  await preview.getByRole('heading',{ name:'Проверка в редакции 2',exact:true }).waitFor();
  assert.equal(await preview.getByRole('link',{ name:'Полезный источник' }).getAttribute('href'),'https://example.test/guide');
  assert.equal(await preview.locator('[data-preview-content]').locator('script, [href^="javascript:"]').count(),0);
  await shot(admin,'06-draft-preview');
  await admin.setViewportSize({ width:390,height:844 });
  assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),true);
  const switcher = admin.getByRole('group',{ name:'Режим конспекта',exact:true });
  await switcher.getByText('Предпросмотр',{ exact:true }).click();
  await preview.getByRole('heading',{ name:'Проверка в редакции 2' }).waitFor();
  assert.equal(await admin.getByLabel('Конспект (Markdown)',{ exact:true }).isVisible(),false);
  await switcher.getByText('Редактор',{ exact:true }).click();
  assert.equal(await admin.getByLabel('Конспект (Markdown)',{ exact:true }).isVisible(),true);
  await admin.setViewportSize({ width:1440,height:950 });
  await admin.getByRole('button',{name:'Сохранить материал',exact:true}).click();
  await shown(admin,'Есть неопубликованные правки',{exact:true});
  await lessonMaterial(admin,'quiz');
  const updatedPrompt = 'Как выбрать следующий рабочий процесс?';
  const quizEditor = admin.locator('.quiz-editor[aria-busy="false"]').getByRole('group',{ name:'Вопрос 1',exact:true });
  await quizEditor.getByLabel('Формулировка').fill(updatedPrompt);
  await quizEditor.getByLabel('Пояснение после сдачи').fill('Пояснение для второй редакции.');
  await admin.getByRole('button',{name:'Сохранить материал',exact:true}).click();
  await lessonMaterial(admin,'notes');
  assert.equal(await admin.getByLabel('Конспект (Markdown)',{exact:true}).inputValue(),draftMarkdown);
  const stale=await replay(admin,editorPath+'?material=notes',{action:'save-material',edit_token:editorToken,notes:'До изменений',notes_format:'markdown'});
  assert.equal(stale.status(),409);
  await open(admin,editorPath);
  await lessonMaterial(admin,'quiz');
  assert.equal(await quizEditor.getByLabel('Формулировка').inputValue(),updatedPrompt);
  await open(admin,editorPath);
  assert.equal((await replay(admin,editorPath,{ action:'draft',edit_token:editorToken,title:'Старая вкладка',notes_format:'markdown' })).status(),409);

  assert.equal((await student.request.get(editorPath)).status(),404);
  const blockedPreview = await student.request.post('/admin/notes-preview',{
    form:{ notes:'## Тест',notes_format:'markdown' }, headers:{ origin }, maxRedirects:0,
  });
  assert.equal(blockedPreview.status(),404);
  await open(student,lessonPath+'?view=notes');
  await student.getByRole('heading',{ name:'Выбор задачи',exact:true }).waitFor();
  assert.equal(await student.getByText(updatedPrompt,{ exact:false }).count(),0);

  await admin.getByRole('button',{ name:'Опубликовать редакцию',exact:true }).click();
  await shown(admin,'Редакция 2',{ exact:true });
  await open(student,lessonPath+'?view=notes');
  await student.getByRole('heading',{ name:'Проверка в редакции 2',exact:true }).waitFor();
  assert.equal(await student.locator('#test-preview-script, [href^="javascript:"]').count(),0);
  assert.equal((await replay(student,lessonPath,{ ...form,submission_id:randomUUID() })).status(),400);
  const replayedOld = await replay(student,lessonPath,form);
  assert.equal(replayedOld.headers().location,resultPath+'#result');

  await open(student,lessonPath+'?view=quiz');
  await student.getByRole('radio',{ name:'С повторяющейся задачи с проверяемым результатом',exact:true }).check();
  await student.getByRole('radio',{ name:'Принять без проверки',exact:true }).check();
  await student.getByRole('button',{ name:'Сдать квиз' }).click();
  await student.locator('#result').getByText('1 из 2',{ exact:true }).waitFor();
  const history = await db.query(
    `SELECT r.version,q.score FROM quiz_attempts q JOIN lesson_revisions r ON r.id=q.revision_id
     WHERE q.assignment_id=$1 ORDER BY r.version`, [assignmentA],
  );
  assert.deepEqual(history.rows,[{ version:1,score:2 },{ version:2,score:1 }]);
  await open(student,resultPath);
  await student.locator('#result').getByText('2 из 2',{ exact:true }).waitFor();
  await shown(student,explanation,{ exact:true });
  await open(admin,groupA);
  await openParticipant(admin,emailA);
  await shown(admin,'Пройдено 1 из 2 уроков',{ exact:true });
  await admin.getByText('История попыток',{ exact:true }).click();
  await shown(admin,'редакция 1',{ exact:false });
  await shown(admin,'редакция 2',{ exact:false });
  await shot(admin,'07-quiz-history');
  console.log('PASS revisions: saved drafts, sanitized desktop/mobile preview, atomic publication, stale form rejection and both results preserved');

  const htmlNotes = `<!doctype html><html><head><style>
    .exercise-card { background:rgb(233,241,252); padding:20px; border-radius:16px; }
    h1 { color:rgb(0,95,204); }
    .exercise-card { background-image:url(https://example.test/external-style-image.png); }
    </style></head><body>
    <section class="exercise-card" onclick="alert(1)">
      <h2>Упражнение в HTML</h2><p>Выберите цель и запишите критерий успеха.</p>
      <details><summary>Подсказка</summary><p>Проверьте результат на трех примерах.</p></details>
      <a href="https://example.test/guide">Открыть источник</a>
    </section>
    <script id="unsafe-html-script">alert(1)</script><meta http-equiv="refresh" content="0;url=https://example.test">
    </body></html>`;
  // Select HTML as soon as the native options arrive, before the deferred editor code can run.
  await admin.addInitScript(() => {
    if (!new URL(window.location.href).searchParams.has('early_format')) return;
    const observer = new window.MutationObserver(() => {
      const option = document.querySelector('select[name="notes_format"] option[value="html"]');
      if (!option) return;
      observer.disconnect();
      option.selected = true;
      option.parentElement.dispatchEvent(new window.Event('change',{bubbles:true}));
    });
    observer.observe(document,{subtree:true,childList:true});
  });
  await open(admin,editorPath+'?material=notes&early_format=1');
  const htmlInput=admin.getByLabel('Конспект (HTML)',{exact:true});
  await htmlInput.waitFor();
  assert.equal(await htmlInput.getAttribute('maxlength'),'160000');
  await admin.getByLabel('Формат конспекта').selectOption('markdown');
  await admin.getByLabel('Конспект (Markdown)',{exact:true}).waitFor();
  await admin.getByLabel('Формат конспекта').selectOption('html');
  await htmlInput.fill(htmlNotes);
  await admin.getByRole('button',{ name:'Обновить предпросмотр',exact:true }).click();
  const previewFrame = admin.frameLocator('iframe[title="HTML-конспект"]');
  await previewFrame.getByRole('heading',{ name:'Упражнение в HTML' }).waitFor();
  assert.equal(await previewFrame.locator('.exercise-card').evaluate(node => getComputedStyle(node).backgroundColor),'rgb(233, 241, 252)');
  assert.equal(await previewFrame.locator('script, [onclick], meta[http-equiv=refresh]').count(),0);
  assert.equal(await previewFrame.getByRole('link',{ name:'Открыть источник' }).getAttribute('rel'),'noopener noreferrer');
  assert.notEqual(await admin.locator('h1').evaluate(node => getComputedStyle(node).color),'rgb(0, 95, 204)');
  await shot(admin,'08-html-preview');
  await admin.getByRole('button',{name:'Сохранить материал',exact:true}).click();
  await lessonMaterial(admin,'notes');
  assert.equal(await admin.getByLabel('Формат конспекта').inputValue(),'html');
  assert.equal(await admin.getByLabel('Конспект (HTML)',{ exact:true }).inputValue(),htmlNotes);
  await open(admin,editorPath);
  await open(student,lessonPath+'?view=notes');
  assert.equal(await student.locator('iframe[title="HTML-конспект"]').count(),0);
  await admin.getByRole('button',{ name:'Опубликовать редакцию' }).click();
  await shown(admin,'Редакция 3',{ exact:true });
  await open(student,lessonPath+'?view=notes');
  const publishedFrame = student.frameLocator('iframe[title="HTML-конспект"]');
  await publishedFrame.getByRole('heading',{ name:'Упражнение в HTML' }).waitFor();
  assert.equal(await publishedFrame.locator('.exercise-card').evaluate(node => getComputedStyle(node).backgroundColor),'rgb(233, 241, 252)');
  await publishedFrame.getByText('Подсказка',{ exact:true }).click();
  await publishedFrame.getByText('Проверьте результат на трех примерах.',{ exact:true }).waitFor();
  await student.setViewportSize({ width:390,height:844 });
  assert.equal(await student.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),true);
  await student.setViewportSize({ width:1440,height:950 });
  assert.equal((await student.request.get(resultPath)).status(),200);
  console.log('PASS HTML notes: complete document and CSS, isolation, persisted format, matching student view and history');

  await open(admin,groupB);
  const assignmentB = await assign(admin,courseId);
  await db.query(oldRelease,[assignmentB,firstLessonId,courseId]);
  await activateAssignment(admin);
  await addMember(admin,'Олег Миронов',emailB);
  assert.equal((await replay(admin,groupB,{ action:'add',name:'Олег Миронов',email:emailB.toUpperCase() })).status(),303);
  const previousLink = await mailFor(emailB,1);
  await openParticipant(admin,emailB);
  await admin.getByRole('button',{ name:'Отправить приглашение еще раз' }).click();
  const replacement = await mailFor(emailB,2);
  assert.notEqual(previousLink,replacement);
  const other = await page();
  assert.equal((await other.request.get(previousLink)).status(),404);
  const hash = createHash('sha256').update(new URL(replacement).searchParams.get('token')).digest('hex');
  await db.query("UPDATE invitations SET expires_at=now()-interval '1 minute' WHERE token_hash=$1",[hash]);
  assert.equal((await other.request.get(replacement)).status(),404);
  await admin.getByRole('button',{ name:'Отправить приглашение еще раз' }).click();
  await activateStudent(other,await mailFor(emailB,3));
  assert.equal(new URL(other.url()).pathname,`/courses/${assignmentB}`);
  assert.equal(await other.getByRole('link',{name:'Консультации',exact:true}).count(),0);
  assert.equal((await other.request.get('/courses/'+assignmentB+'/consultations')).status(),404);
  assert.equal((await replay(other,'/courses/'+assignmentB+'/consultations',bookForm)).status(),404);
  assert.equal((await replay(other,consultationPath,bookForm)).status(),404);
  const notesOnlyRow = other.locator('#outline-'+secondId);
  await notesOnlyRow.locator('summary').click();
  const notesOnly = other.getByRole('button',{name:'Конспект пройден · урок 2',exact:true});
  await notesOnly.click();
  await shown(other,'Пройдено 1 из 2 уроков',{exact:true});
  assert.equal(await notesOnlyRow.locator('progress').getAttribute('value'),'100');
  assert.ok(await notesOnlyRow.getByText('Пройден',{exact:true}).isVisible());
  await notesOnly.click();
  await shown(other,'Пройдено 0 из 2 уроков',{exact:true});
  assert.equal(await notesOnlyRow.locator('progress').getAttribute('value'),'0');
  console.log('PASS lesson list: initially collapsed, keyboard and pointer disclosure, mobile width, partial and complete progress, workshop link and mark retention');
  console.log('PASS outline: deep links, drawer, reversible material marks, quiz grading and completion of a lesson without a quiz');
  const scheduledPath = `/courses/${assignmentB}/lessons/${lessonId}`;
  assert.equal((await other.request.get(scheduledPath)).status(),200);
  assert.equal((await replay(other,scheduledPath,{action:'start'})).status(),303);
  assert.equal((await other.request.get(lessonPath)).status(),404);
  assert.equal((await other.request.get(resultPath)).status(),404);
  assert.equal((await other.request.get(calendarPath)).status(),404);
  assert.equal((await other.request.get(workshopUrl)).status(),404);
  assert.equal((await other.request.get(workshopUrl.replace(assignmentA,assignmentB))).status(),404);
  const otherCalendar = await other.request.get(`/courses/${assignmentB}/calendar?month=${meetingDay.slice(0,7)}`);
  assert.equal(otherCalendar.status(),200);
  assert.doesNotMatch(await otherCalendar.text(), /Практический разбор в Zoom|12345678901/);
  console.log('PASS calendar: all published lessons open despite legacy release dates, Zoom linked to a lesson, reschedule and cancel, participant views and group access');
  assert.equal((await student.request.get(`/courses/${assignmentB}`)).status(),404);
  assert.equal((await replay(other,lessonPath,form)).status(),404);
  const crossOrigin = await student.request.post(lessonPath,{ form,headers:{ origin:'https://example.test' },maxRedirects:0 });
  assert.equal(crossOrigin.status(),403);

  await open(admin,'/admin/participants');
  assert.equal(new URL(admin.url()).pathname,'/admin/groups/participants');
  await admin.getByRole('combobox',{name:'Фильтр по группе'}).selectOption(groupId);
  await admin.waitForURL(url=>url.searchParams.get('group')===groupId);
  assert.equal(await admin.locator('[data-participant]').filter({hasText:emailB}).count(),0);
  await openParticipant(admin,emailA);
  await admin.getByRole('link',{name:'К списку участников'}).click();
  assert.equal(await admin.getByRole('combobox',{name:'Фильтр по группе'}).inputValue(),groupId);
  await admin.getByRole('combobox',{name:'Фильтр по группе'}).selectOption('');
  await admin.waitForURL(url=>!url.searchParams.get('group'));
  const rosterSearch=admin.getByRole('searchbox',{name:'Поиск участников по имени или email'});
  await rosterSearch.fill(emailB.toUpperCase());
  assert.equal(await admin.locator('[data-participant]:visible').count(),1);
  await shown(admin,emailB,{exact:true});
  await rosterSearch.fill('missing-'+unique);
  await shown(admin,'По вашему запросу никого не найдено.',{exact:true});
  await rosterSearch.fill('Анна Соколова');
  await openParticipant(admin,emailA);
  await admin.getByRole('link',{name:'К списку участников'}).click();
  await open(admin,groupA);
  await openParticipant(admin,emailA);
  await admin.getByRole('button',{ name:'Отозвать доступ',exact:true }).click();
  await shown(admin,'Доступ отозван',{ exact:true });
  assert.equal((await student.request.get(lessonPath)).status(),404);
  assert.equal((await replay(student,lessonPath,form)).status(),404);
  await open(student,'/courses');
  await student.getByRole('heading',{name:'Курс пока не назначен'}).waitFor();
  await admin.getByRole('link',{name:/К группе/}).click();
  await addMember(admin,'Анна Соколова',emailA,1);
  await open(student,programA);
  await shown(student,'Пройдено 1 из 2 уроков',{ exact:true });
  console.log('PASS access: independent groups, direct URL and POST denied, revoked/expired links, resend and progress restored on rejoin');

  const folder = await mkdtemp(join(tmpdir(),'practico-author-'));
  try {
    const source = join(folder,'lesson.json');
    const draftTitle = 'Критерии качества рабочего сценария';
    await writeFile(join(folder,'notes.html'),'<style>.practice{padding:16px}</style><section class="practice"><h2>Первая версия конспекта</h2><p>Сформулируйте критерий.</p></section>');
    await writeFile(source,JSON.stringify({
      title:draftTitle,video:'https://youtu.be/aircAruvnKk',notesFile:'notes.html',
      quiz:[{ prompt:'Что нужно сформулировать?',options:['Критерий','Дату встречи'],correct:'0' }],
    }));
    const created = await author('draft',courseId,source);
    assert.equal(created.status,'draft');
    const live = `${programA}/lessons/${created.id}`;
    assert.equal((await student.request.get(created.previewUrl)).status(),404);
    assert.equal((await student.request.get(live)).status(),404);
    await open(admin,created.previewUrl);
    await admin.getByRole('heading',{ name:draftTitle,exact:true }).waitFor();
    await admin.frameLocator('iframe[title="HTML-конспект"]').getByRole('heading',{ name:'Первая версия конспекта',exact:true }).waitFor();
    const first = await author('show',courseId,created.id);
    await writeFile(join(folder,'notes.html'),'<h2>Уточненный конспект</h2><p>Запишите проверяемый критерий.</p>');
    await writeFile(source,JSON.stringify({editToken:first.editToken,notesFile:'notes.html'}));
    await author('draft',courseId,source,created.id);

    const previewPath = new URL(created.previewUrl).pathname;
    assert.equal((await replay(admin,previewPath,{ action:'approve',edit_token:first.editToken })).status(),409);
    assert.equal((await student.request.get(live)).status(),404);
    await open(admin,previewPath);
    await admin.frameLocator('iframe[title="HTML-конспект"]').getByRole('heading',{ name:'Уточненный конспект',exact:true }).waitFor();
    const reviewTabs = admin.getByRole('navigation',{ name:'Разделы урока' });
    await reviewTabs.getByRole('link',{ name:'Видео',exact:true }).click();
    await admin.getByRole('link',{ name:'Смотреть видео',exact:true }).waitFor();
    await reviewTabs.getByRole('link',{ name:'Квиз',exact:true }).click();
    await admin.getByRole('group',{ name:/Что нужно сформулировать/ }).waitFor();
    await admin.getByRole('button',{ name:'Одобрить и опубликовать',exact:true }).click();
    await shown(admin,'Урок опубликован.',{ exact:true });
    await open(student,live+'?view=notes');
    await student.frameLocator('iframe[title="HTML-конспект"]').getByRole('heading',{ name:'Уточненный конспект',exact:true }).waitFor();
    console.log('PASS Codex authoring: create and revise lesson, preview HTML, video and quiz, reject stale approval and publish via admin');
  } finally {
    await rm(folder,{ recursive:true,force:true });
  }

  const recovery = await page();
  await open(recovery,'/login');
  await recovery.getByRole('link',{ name:'Забыли пароль?' }).click();
  await recovery.getByRole('heading',{ name:'Восстановление пароля' }).waitFor();
  await shot(recovery,'00-password-recovery');
  for (const email of [unknownEmail,emailA]) {
    await open(recovery,'/forgot-password');
    await recovery.getByLabel('Email',{ exact:true }).fill(email);
    await recovery.getByRole('button',{ name:'Отправить ссылку' }).click();
    await shown(recovery,'Если аккаунт с таким email есть, мы отправим ссылку для восстановления. Проверьте входящие и спам.',{ exact:true });
  }
  const resetLink = await mailFor(emailA,1,'Восстановление пароля Practico');
  assert.equal((await open(recovery,resetLink)).status(),200);
  const newPassword = 'New-local-participant-321';
  await recovery.getByLabel('Новый пароль',{ exact:true }).fill(newPassword);
  await recovery.getByLabel('Повторите пароль',{ exact:true }).fill(password);
  await recovery.getByRole('button',{ name:'Сохранить пароль' }).click();
  await shown(recovery,'Пароли должны совпадать.',{ exact:true });
  await recovery.getByLabel('Новый пароль',{ exact:true }).fill(newPassword);
  await recovery.getByLabel('Повторите пароль',{ exact:true }).fill(newPassword);
  await recovery.getByRole('button',{ name:'Сохранить пароль' }).click();
  await shown(recovery,'Пароль обновлен. Войдите с новым паролем.',{ exact:true });
  assert.equal((await recovery.request.get(resetLink)).status(),404);
  const revokedSession = await student.request.get('/courses',{maxRedirects:0});
  assert.equal(revokedSession.status(),302);
  assert.equal(new URL(revokedSession.headers().location,origin).pathname,'/login');
  await login(recovery,emailA,password);
  await recovery.getByRole('alert').waitFor();
  await recovery.getByLabel('Пароль',{ exact:true }).fill(newPassword);
  await recovery.getByRole('checkbox',{ name:'Запомнить меня' }).check();
  await recovery.getByRole('button',{ name:'Войти',exact:true }).click();
  await recovery.waitForURL('**/courses**');
  assert.ok((await recovery.context().cookies()).some(cookie => cookie.name.endsWith('.session_token') && cookie.expires > 0));
  console.log('PASS sign-in and recovery: responsive form, anonymous request feedback, Mailpit, one-use reset link, session revocation and remembered sign-in');
  const secondDevice = await page();
  const settingsPath = '/courses/password';
  await open(secondDevice,settingsPath);
  assert.equal(new URL(secondDevice.url()).pathname,'/login');
  await secondDevice.getByLabel('Email',{exact:true}).fill(emailA);
  await secondDevice.getByLabel('Пароль',{exact:true}).fill(newPassword);
  await secondDevice.getByRole('button',{name:'Войти',exact:true}).click();
  await secondDevice.waitForURL('**/courses/password');
  await recovery.setViewportSize({width:320,height:800});
  await recovery.getByRole('button',{name:'Меню профиля'}).press('Enter');
  await recovery.getByRole('link',{name:'Сменить пароль'}).press('Enter');
  await recovery.getByRole('heading',{name:'Смена пароля'}).waitFor();
  assert.equal(await recovery.getByRole('link',{name:'Отмена',exact:true}).getAttribute('href'),programA);
  await recovery.evaluate(() => document.fonts.ready);
  assert.ok(await recovery.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  const updatedPassword = 'Changed-in-profile-'+unique;
  const currentField = recovery.getByLabel('Текущий пароль',{exact:true});
  const nextField = recovery.getByLabel('Новый пароль',{exact:true});
  const confirmField = recovery.getByLabel('Повторите новый пароль',{exact:true});
  const save = recovery.getByRole('button',{name:'Сохранить пароль'});
  await currentField.fill(newPassword);
  await nextField.fill(updatedPassword);
  await confirmField.fill(newPassword);
  const passwordFields = [currentField,nextField,confirmField];
  for (const field of passwordFields) {
    const id = await field.getAttribute('id');
    const value = await field.inputValue();
    const toggle = recovery.locator(`button[aria-controls="${id}"]`);
    await toggle.and(recovery.getByRole('button',{name:'Показать пароль',exact:true})).waitFor();
    await toggle.press('Enter');
    await toggle.and(recovery.getByRole('button',{name:'Скрыть пароль',exact:true})).waitFor();
    for (const input of passwordFields) {
      assert.equal(await input.getAttribute('type'),input === field ? 'text' : 'password');
    }
    await toggle.click();
    await toggle.and(recovery.getByRole('button',{name:'Показать пароль',exact:true})).waitFor();
    assert.equal(await field.getAttribute('type'),'password');
    assert.equal(await field.inputValue(),value);
  }
  await save.click();
  await shown(recovery,'Пароли должны совпадать.',{exact:true});
  await currentField.fill('Incorrect-local-password');
  await nextField.fill(updatedPassword);
  await confirmField.fill(updatedPassword);
  await save.click();
  await shown(recovery,'Неверный текущий пароль.',{exact:true});
  assert.equal(await currentField.inputValue(),'');
  await currentField.fill(newPassword);
  await nextField.fill(updatedPassword);
  await confirmField.fill(updatedPassword);
  await save.click();
  await recovery.getByRole('status').getByText(/Пароль изменен/).waitFor();
  await recovery.getByRole('link',{name:'Вернуться к обучению'}).click();
  assert.equal(new URL(recovery.url()).pathname,programA);
  await open(secondDevice,settingsPath);
  assert.equal(new URL(secondDevice.url()).pathname,'/login');
  await login(secondDevice,emailA,newPassword);
  await secondDevice.getByRole('alert').waitFor();
  await login(secondDevice,emailA,updatedPassword);
  await secondDevice.waitForURL('**/courses/**');
  console.log('PASS profile password change: menu, current password and confirmation, session rotation, old password rejected and new password accepted');
  // Two eligible students share a group, its slots and a one-consultation allowance each.
  await open(admin,groupA);
  await addMember(admin,'Олег Миронов',emailB,1);
  await open(other,'/courses');
  await other.getByRole('heading',{name:'Программа курса',exact:true}).waitFor();
  assert.equal(new URL(other.url()).pathname,programA);
  const courseSwitcher = other.locator('.study-sidebar .course-switcher');
  assert.match(await courseSwitcher.locator('summary').getAttribute('aria-label'),/Сменить группу/);
  await courseSwitcher.locator('summary').click();
  assert.equal(await courseSwitcher.getByRole('link').count(),2);
  await courseSwitcher.locator(`a[href="/courses/${assignmentB}"]`).click();
  assert.equal(new URL(other.url()).pathname,`/courses/${assignmentB}`);
  await open(other,'/login?next='+encodeURIComponent('/courses/'+assignmentB));
  assert.equal(new URL(other.url()).pathname,`/courses/${assignmentB}`);
  const availableSlots = [];
  for (const hour of ['09','10']) {
    const response = await replay(admin,calendarAdminPath,{ action:'add-slot',assignment_id:assignmentA,
      slot_start:meetingDay+'T'+hour+':00',slot_end:meetingDay+'T'+hour+':30' });
    assert.equal(response.status(),303);
  }
  await open(recovery,consultationPath);
  await recovery.getByRole('link',{name:'Записаться',exact:true}).click();
  await recovery.setViewportSize({width:320,height:800});
  const picker = recovery.locator('#choose-time');
  await picker.waitFor();
  await recovery.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => window.requestAnimationFrame(resolve));
  });
  const pickerWidth = await recovery.evaluate(() => document.documentElement.scrollWidth);
  assert.equal(pickerWidth,320,'Consultation picker must fit the mobile viewport');
  for (const radio of await picker.getByRole('radio').all()) {
    await radio.check();
    const form = await picker.evaluate(el => Object.fromEntries(new FormData(el)));
    availableSlots.push({...form,request_id:randomUUID()});
  }
  await shot(recovery,'13-slot-picker');
  await picker.getByRole('button',{name:'Подтвердить запись'}).click();
  await recovery.locator('#my-bookings .toolbar').filter({hasText:'Запланирована'}).getByText(/10:00 – 10:30/).waitFor();
  await recovery.getByRole('button',{name:'Отменить запись'}).click();
  await recovery.getByRole('button',{name:'Да, отменить',exact:true}).click();
  await recovery.setViewportSize({width:1440,height:950});
  assert.equal(availableSlots.length,2);
  const oneCredit = await Promise.all(availableSlots.map(slot => replay(recovery,consultationPath,slot)));
  assert.deepEqual(oneCredit.map(r=>r.status()).sort(),[303,400]);
  await open(recovery,consultationPath);
  await recovery.getByRole('button',{name:'Отменить запись'}).click();
  await recovery.getByRole('button',{name:'Да, отменить',exact:true}).click();
  const singleSlot = await Promise.all([recovery,other].map(target =>
    replay(target,consultationPath,{...availableSlots[0],request_id:randomUUID()})));
  assert.deepEqual(singleSlot.map(r=>r.status()).sort(),[303,400]);
  for (const slot of availableSlots) {
    const {rows:[booking]} = await db.query('SELECT id FROM consultation_bookings WHERE slot_id=$1 AND cancelled_at IS NULL',[slot.slot_id]);
    const close = {action:'close-slot',assignment_id:assignmentA,slot_id:slot.slot_id};
    if (booking) {
      assert.equal((await replay(admin,calendarAdminPath,close)).status(),400);
      close.action = 'cancel-slot-booking';
      assert.equal((await replay(admin,calendarAdminPath,{...close,booking_id:randomUUID()})).status(),400);
      close.booking_id = booking.id;
    }
    assert.equal((await replay(admin,calendarAdminPath,close)).status(),303);
  }
  const batch = {action:'add-availability',assignment_id:assignmentA,window_date:meetingDay,window_from:'08:00',window_until:'09:00',duration:'20'};
  const simultaneousWindows = await Promise.all([replay(admin,calendarAdminPath,batch),replay(admin,calendarAdminPath,batch)]);
  assert.deepEqual(simultaneousWindows.map(response => response.status()).sort(),[303,400]);
  const addedSlots = await db.query(
    `SELECT s.id FROM consultation_slots s JOIN course_assignments a ON a.group_id=s.group_id
     WHERE a.id=$1 AND s.starts_at >= $2 AND s.starts_at < $3`,[assignmentA,meetingDay+'T08:00+03:00',meetingDay+'T09:00+03:00']);
  assert.equal(addedSlots.rowCount,3);
  console.log('PASS availability: two windows, duration change, preview and remainder, mobile width, atomic conflict and duplicate submissions, individual participant slots');
  console.log('PASS simultaneous bookings: one credit cannot reserve two slots, one slot cannot admit two students');

} finally {
  await Promise.all(contexts.map(context => context.close()));
  await browser.close();
  await db.end();
}
