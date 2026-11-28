import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { passwordHash, setCredential } from '../src/server/auth.ts';
import { db, transaction } from '../src/server/db.ts';
import { lessonForm, writeLesson } from '../src/server/lesson-editor.ts';

const origin=process.env.APP_ORIGIN;
for (const url of [origin,process.env.DATABASE_URL]) {
  assert.ok(['127.0.0.1','localhost'].includes(new URL(url).hostname));
}
const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
const newPage=()=>browser.newPage({baseURL:origin,viewport:{width:1440,height:980}});
const [admin,student,editor,anonymous]=await Promise.all([newPage(),newPage(),newPage(),newPage()]);
const [studentId,editorId,groupId,courseId,plainCourse,assignment,plainAssignment]=Array.from({length:7},()=>randomUUID());
const emailFor=id=>id+'@practico.test';
const password=randomUUID();
const program='/courses/'+assignment;
const config='/admin/appearance';
const editorPath='/admin/courses/'+courseId;
const custom=editorPath+'/appearance';
const file='public/brand/access-folds.webp';
const save='Сохранить оформление';
const hello='Оформление сохранено.';
const preview=admin.locator('[data-preview]');
const style=(element,name)=>element.evaluate((el,key)=>el.style.getPropertyValue(key),name);
let snapshot;
let originalAssets;

async function login(page,email,secret,path) {
  await page.goto('/login');
  await page.getByLabel('Email',{exact:true}).fill(email);
  await page.getByLabel('Пароль',{exact:true}).fill(secret);
  await Promise.all([
    page.waitForURL(url=>url.pathname.startsWith(path)),
    page.getByRole('button',{name:'Войти',exact:true}).click(),
  ]);
}
async function shot(page,name) {
  if (!process.env.DEMO_DIR) return;
  await mkdir(process.env.DEMO_DIR,{recursive:true});
  await page.locator('html').evaluate(async el=>{await el.ownerDocument.fonts.ready; el.ownerDocument.defaultView.scrollTo(0,0);});
  await page.screenshot({path:join(process.env.DEMO_DIR,name+'.png'),animations:'disabled'});
}

try {
  snapshot=(await db.query('SELECT config,revision FROM platform_appearance WHERE singleton')).rows[0];
  originalAssets=(await db.query('SELECT id,slot,mime_type,bytes FROM appearance_assets WHERE course_id IS NULL')).rows;
  await transaction(async client=>{
    await client.query("UPDATE platform_appearance SET config='{}',revision=gen_random_uuid() WHERE singleton");
    await client.query('DELETE FROM appearance_assets WHERE course_id IS NULL');
    const hashed=await passwordHash(password);
    for (const [id,role] of [[studentId,'student'],[editorId,'editor']]) {
      await client.query(`INSERT INTO "user"(id,name,email,role,"emailVerified",activated_at) VALUES ($1,$2,$3,$4,true,now())`,[id,'Тестовый участник',emailFor(id),role]);
      await setCredential(client,id,hashed);
    }
    await client.query("INSERT INTO groups(id,name,timezone) VALUES ($1,'Демонстрационная группа','Europe/Moscow')",[groupId]);
    await client.query("INSERT INTO courses(id,title,status,homework_enabled) VALUES ($1,'ИИ в рабочих процессах','published',true),($2,'Практика с AI-агентами','published',false)",[courseId,plainCourse]);
    await client.query("INSERT INTO course_assignments(id,course_id,group_id,status) VALUES ($1,$2,$3,'active'),($4,$5,$3,'active')",[assignment,courseId,groupId,plainAssignment,plainCourse]);
    await client.query('INSERT INTO group_memberships(user_id,group_id) VALUES ($1,$2)',[studentId,groupId]);
  });
  await writeLesson(courseId,null,lessonForm({
    title:'Подготовка рабочего сценария',video:'',notes:'Материалы урока',notesFormat:'markdown',quiz:[],
  },''),true);
  await login(admin,process.env.ADMIN_EMAIL,process.env.ADMIN_PASSWORD,'/admin');
  await admin.goto('/admin/profile');
  await admin.getByRole('link',{name:'Оформление',exact:true}).click();
  assert.equal(new URL(admin.url()).pathname,config);
  assert.equal(await style(preview,'--color-accent'),'#005fcc');
  await shot(admin,'admin-appearance');
  await admin.getByRole('button',{name:'Ночь',exact:true}).click();
  assert.equal(await style(preview,'--color-accent'),'#92bcff');
  assert.equal(await style(admin.locator('html'),'--color-accent'),'#005fcc');
  await admin.getByLabel('Плотность интерфейса').selectOption('compact');
  await admin.getByLabel('Скругление',{exact:true}).fill('28');
  await admin.getByLabel('Размер текста',{exact:true}).fill('17');
  await admin.getByLabel('Ширина меню',{exact:true}).fill('308');
  await admin.getByLabel('Плавные переходы и анимации').uncheck();
  await admin.getByLabel('Название кабинета',{exact:true}).fill('Practico Lab');
  await admin.getByLabel('Расположение меню').selectOption('right');
  await admin.getByLabel('Активный пункт').selectOption('solid');
  await admin.getByRole('button',{name:'Поднять «AI-помощник»'}).click();
  await admin.locator('[data-menu-edit="calendar"] summary').click();
  await admin.getByLabel('Название пункта «Календарь»').fill('Расписание');
  await admin.getByLabel('Показывать пункт «Обратная связь»').uncheck();
  await admin.getByLabel('Мой прогресс',{exact:true}).uncheck();
  await admin.getByLabel('Компоновка страницы').selectOption('stacked');
  assert.equal(await preview.locator('.look-program').getAttribute('data-menu-position'),'right');
  assert.equal(await preview.locator('[data-preview-menu-item=calendar] [data-preview-label]').textContent(),'Расписание');
  assert.equal(await preview.locator('[data-preview-menu-item]:not([hidden])').nth(1).getAttribute('data-preview-menu-item'),'assistant');
  assert.ok(await preview.locator('[data-home-block=progress]').isHidden());
  if (process.env.DEMO_DIR) {
    const path=join(process.env.DEMO_DIR,'menu-appearance.png');
    await admin.locator('section[aria-labelledby=appearance-menu]').screenshot({path,animations:'disabled'});
  }
  await admin.getByLabel('Логотип',{exact:true}).setInputFiles('public/brand/practico-logo.png');
  await admin.getByLabel('Иконка вкладки',{exact:true}).setInputFiles('public/brand/practico-logo.png');
  await admin.getByLabel('Изображение на входе',{exact:true}).setInputFiles(file);
  await admin.getByRole('button',{name:'Вход',exact:true}).click();
  assert.ok(await admin.locator('[data-look=login]').isVisible());
  assert.match(await style(preview,'--preview-login-image'),/blob:/);
  await admin.getByRole('button',{name:'Кабинет',exact:true}).click();
  await admin.getByRole('button',{name:save}).click();
  await admin.getByRole('status',{name:''}).filter({hasText:hello}).waitFor();
  assert.equal(await admin.locator('html').getAttribute('data-dark'),'true');
  assert.equal(await admin.locator('html').getAttribute('data-motion'),'quiet');
  assert.equal(await style(admin.locator('html'),'--radius-panel'),'28px');
  assert.equal(await admin.locator('section.appearance-card').first().evaluate(el=>el.ownerDocument.defaultView.getComputedStyle(el).borderRadius),'28px');
  await shot(admin,'admin-appearance-night');

  const signIn=await anonymous.goto('/login');
  assert.equal(signIn.status(),200);
  assert.match(await anonymous.title(),/Practico Lab/);
  const logo=await anonymous.locator('img.brand-image').getAttribute('src');
  const favicon=await anonymous.locator('link[rel=icon]').getAttribute('href');
  const loginAsset=(await style(anonymous.locator('html'),'--login-image')).match(/"([^"]+)"/)[1];
  for (const path of [logo,favicon,loginAsset]) {
    assert.match(path,/^\/appearance-assets\//);
    const image=await anonymous.request.get(path);
    assert.equal(image.status(),200);
    assert.match(image.headers()['content-type'],/^image\//);
  }
  assert.equal(await anonymous.locator('.access-art').evaluate(el=>el.ownerDocument.defaultView.getComputedStyle(el,'::before').animationName),'none');

  const revision=await admin.locator('[name=revision]').inputValue();
  await admin.locator('#color_text').fill('#192332');
  await admin.getByRole('button',{name:save}).click();
  await admin.getByRole('alert').waitFor();
  assert.match(await admin.getByRole('alert').innerText(),/контрастирует/);
  assert.equal(await admin.locator('[name=revision]').inputValue(),revision);
  assert.equal(await style(admin.locator('html'),'--color-ink'),'#eff5ff');

  await login(editor,emailFor(editorId),password,'/admin');
  assert.equal((await editor.request.get(config)).status(),404);
  assert.equal((await editor.request.get(custom)).status(),404);
  await admin.goto(editorPath);
  await admin.getByRole('link',{name:'Оформление курса',exact:true}).click();
  assert.equal(new URL(admin.url()).pathname,custom);
  await admin.getByLabel('Свой акцент для курса').check();
  await admin.locator('#color_accent').fill('#7ae5bf');
  await admin.getByLabel('Своя обложка для курса').check();
  await admin.getByLabel('Свое меню для курса').check();
  await admin.getByLabel('Расположение меню').selectOption('drawer');
  await admin.getByLabel('Раздел домашних заданий').selectOption('menu');
  await admin.getByLabel('Свои блоки программы для курса').check();
  await admin.getByLabel('Мой прогресс',{exact:true}).check();
  await admin.getByLabel('Вид обложки').selectOption('image');
  await admin.getByLabel('Изображение обложки',{exact:true}).setInputFiles(file);
  await admin.getByLabel('Положение рисунка').selectOption('top');
  assert.match(await style(preview,'--cover-image'),/blob:/);
  await admin.getByRole('button',{name:save}).click();
  await admin.getByText(hello,{exact:true}).waitFor();
  await shot(admin,'course-appearance');
  const coverPath=(await style(preview,'--cover-image')).match(/"([^"]+)"/)[1];
  assert.equal((await anonymous.request.get(coverPath)).status(),404);

  await login(student,emailFor(studentId),password,'/courses');
  assert.equal((await student.request.get(config)).status(),404);
  assert.equal((await student.request.get(coverPath)).status(),200);
  await student.locator('.course-choice').filter({hasText:'ИИ в рабочих процессах'}).click();
  assert.equal(new URL(student.url()).pathname,program);
  assert.equal(await style(student.locator('html'),'--cover-position'),'top');
  assert.equal(await style(student.locator('html'),'--color-accent'),'#7ae5bf');
  assert.match(await student.locator('.course-overview').evaluate(el=>el.ownerDocument.defaultView.getComputedStyle(el).backgroundImage),new RegExp(coverPath));
  const studyMenu=student.locator('.study-shell');
  assert.equal(await studyMenu.getAttribute('data-menu-position'),'drawer');
  assert.ok(await student.locator('.study-sidebar').isHidden());
  assert.ok(await student.getByRole('heading',{name:'Мой прогресс',exact:true}).isVisible());
  await student.getByRole('button',{name:'Открыть навигацию'}).click();
  const drawer=student.locator('#study-menu');
  await drawer.getByRole('link',{name:'Расписание',exact:true}).waitFor();
  assert.equal(await drawer.locator('[data-menu-item=feedback]').count(),0);
  assert.equal(await drawer.locator('[data-menu-item=consultations]').count(),0);
  assert.equal(await drawer.locator('.study-destinations > li > [data-menu-item=homework]').getAttribute('href'),program+'/homework');
  await shot(student,'student-program-night');
  await student.goto('/courses/'+plainAssignment);
  assert.equal(await style(student.locator('html'),'--color-accent'),'#92bcff');
  assert.equal(await studyMenu.getAttribute('data-menu-position'),'right');
  const sidebar=await student.locator('.study-sidebar').boundingBox();
  const content=await student.locator('.study-body').boundingBox();
  assert.ok(sidebar.x >= content.x + content.width - 1);
  assert.ok(await student.locator('.program-columns.stacked').isVisible());
  assert.equal(await student.getByRole('heading',{name:'Мой прогресс',exact:true}).count(),0);
  assert.doesNotMatch(await style(student.locator('html'),'--cover-image'),new RegExp(coverPath));

  await student.goto('/courses/assistant?course='+assignment);
  await shot(student,'student-mcp');
  const assistantUrl=student.url();
  await student.getByRole('tab',{name:'Codex',exact:true}).click();
  assert.equal(student.url(),assistantUrl);
  await student.setViewportSize({width:320,height:800});
  assert.equal(await student.locator('html').evaluate(el=>el.scrollWidth),320);
  await shot(student,'student-mcp-mobile');
  await admin.setViewportSize({width:320,height:820});
  await admin.goto(config);
  assert.equal(await admin.locator('html').evaluate(el=>el.scrollWidth),320);
  await shot(admin,'admin-appearance-mobile');

  await admin.goto(custom);
  await admin.getByLabel('Свой акцент для курса').uncheck();
  await admin.getByLabel('Своя обложка для курса').uncheck();
  await admin.getByLabel('Свое меню для курса').uncheck();
  await admin.getByLabel('Свои блоки программы для курса').uncheck();
  await admin.getByRole('button',{name:save}).click();
  await admin.getByText(hello,{exact:true}).waitFor();
  await student.goto(program);
  assert.equal(await style(student.locator('html'),'--color-accent'),'#92bcff');
  assert.equal(await studyMenu.getAttribute('data-menu-position'),'right');
  assert.ok(await student.locator('.program-columns.stacked').isVisible());
  assert.equal(await student.getByRole('heading',{name:'Мой прогресс',exact:true}).count(),0);
  assert.doesNotMatch(await style(student.locator('html'),'--cover-image'),new RegExp(coverPath));

  await admin.goto(config);
  await admin.locator('[name=revision]').evaluate(el=>{el.value='stale';});
  await admin.getByRole('button',{name:save}).click();
  await admin.getByRole('link',{name:'Загрузить актуальные настройки'}).waitFor();
  assert.match(await admin.getByRole('alert').innerText(),/уже изменились/);
  console.log('Appearance preview, menu ordering and labels, mobile drawer, program blocks, image access, inheritance and stale edits passed');
} finally {
  await browser.close();
  if (snapshot && originalAssets) {
    await transaction(async client=>{
      await client.query('DELETE FROM appearance_assets WHERE course_id IS NULL');
      for (const asset of originalAssets) await client.query(
        'INSERT INTO appearance_assets(id,slot,mime_type,bytes) VALUES ($1,$2,$3,$4)',[asset.id,asset.slot,asset.mime_type,asset.bytes],
      );
      await client.query('UPDATE platform_appearance SET config=$1,revision=$2 WHERE singleton',[JSON.stringify(snapshot.config),snapshot.revision]);
    });
  }
  await db.end();
}
