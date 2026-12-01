import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { contrast, palettes } from '../src/lib/appearance.ts';
import { activateAssignment, assignCourse, publishCourse } from '../src/server/admin.ts';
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
const personal='/profile/appearance';
const editorPath='/admin/courses/'+courseId;
const custom=editorPath+'/appearance';
const file='public/brand/access-folds.webp';
const save='Сохранить оформление';
const hello='Оформление сохранено.';
const preview=admin.locator('[data-preview]');
const style=(element,name)=>element.evaluate((el,key)=>el.style.getPropertyValue(key),name);
const html=page=>page.locator('html');
const toggle=(page,dark)=>page.getByRole('button',{name:dark ? 'Включить темную тему' : 'Включить светлую тему'});
async function elementContrast(locator,foreground,background) {
  const colors=await locator.evaluate((element,properties)=>{
    const style=element.ownerDocument.defaultView.getComputedStyle(element);
    return properties.map(property=>style.getPropertyValue(property));
  },[foreground,background]);
  const hex=value=>'#'+value.match(/\d+/g).map(channel=>Number(channel).toString(16).padStart(2,'0')).join('');
  return contrast(...colors.map(hex));
}
async function switchTheme(page,mode) {
  const currentUrl=page.url();
  const [saved]=await Promise.all([
    page.waitForResponse(response=>new URL(response.url()).pathname===personal && response.request().method()==='POST'),
    toggle(page,mode==='dark').click(),
  ]);
  assert.equal(saved.status(),204,saved.status()===204 ? undefined : await saved.text());
  await page.locator('html[data-theme="'+mode+'"]').waitFor({state:'attached'});
  assert.equal(page.url(),currentUrl);
}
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

async function checkCatalogCovers() {
  const catalog='/admin/courses';
  const title='Основы продуктовой аналитики · '+randomUUID().slice(0,6);
  const form=admin.locator('#create-course');
  const input=form.getByLabel('Обложка курса (необязательно)',{exact:true});
  const submit=form.getByRole('button',{name:'Создать курс',exact:true});
  const plainFile={name:'cover.png',mimeType:'image/png',buffer:Buffer.from('not an image')};
  await admin.setViewportSize({width:1440,height:980});
  await admin.goto(catalog);
  await switchTheme(admin,'light');
  await admin.getByRole('link',{name:'Новый курс',exact:true}).click();
  await form.getByLabel('Название курса',{exact:true}).fill(title);
  await input.setInputFiles(plainFile);
  await submit.click();
  await form.getByRole('alert').filter({hasText:'PNG, JPEG или WebP'}).waitFor();
  assert.equal(await input.getAttribute('aria-invalid'),'true');
  assert.equal((await db.query('SELECT id FROM courses WHERE title=$1',[title])).rowCount,0);
  assert.equal(await form.getByLabel('Название курса',{exact:true}).inputValue(),title);

  await input.setInputFiles(file);
  await form.locator('img[src^="blob:"]').evaluate(image=>image.decode());
  assert.equal(await form.locator('[data-file-name]').textContent(),'access-folds.webp');
  assert.ok(await form.getByRole('alert').isHidden());
  await shot(admin,'catalog-create-cover');
  await submit.click();
  const banner=admin.locator('.admin-course-cover');
  await banner.waitFor();
  const detail=new URL(admin.url()).pathname;
  const id=detail.split('/').at(-1);
  const firstCover=await banner.getAttribute('src');
  assert.match(firstCover,/^\/appearance-assets\//);
  assert.equal((await admin.request.get(firstCover)).headers()['content-type'],'image/webp');
  for (const outsider of [anonymous,student]) assert.equal((await outsider.request.get(firstCover)).status(),404);
  await writeLesson(id,null,lessonForm({title:'Знакомство с курсом',video:'',notes:'Материалы урока',notesFormat:'markdown',quiz:[]},''),true);
  await publishCourse(id);
  const enrollment=await assignCourse(groupId,id);
  await activateAssignment(groupId,enrollment.id);
  await student.goto('/courses');
  const choice=student.locator('.course-choice[href="/courses/'+enrollment.id+'"]');
  assert.ok((await style(choice.locator('.course-choice-art'),'--cover-image')).includes(firstCover));
  await choice.click();
  const studentCover=()=>student.locator('.course-overview').evaluate(el=>el.ownerDocument.defaultView.getComputedStyle(el).backgroundImage);
  assert.ok((await studentCover()).includes(firstCover));

  const search=catalog+'?q='+encodeURIComponent(title);
  await admin.goto(search);
  const thumb=admin.locator('.directory-row[href="'+detail+'"] .directory-cover-thumb');
  const edit=admin.locator('#cover-'+id);
  const change=edit.getByLabel('Обложка курса',{exact:true});
  const saveCover=edit.getByRole('button',{name:'Сохранить обложку',exact:true});
  const editPath=catalog+'?cover='+id;
  assert.equal(await thumb.getAttribute('src'),firstCover);
  await edit.locator('summary').click();
  const revision=await edit.locator('[name=revision]').inputValue();
  const oversized={name:'large.webp',mimeType:'image/webp',buffer:Buffer.alloc(5*1024*1024+1)};
  const tooLarge=await admin.request.post(editPath,{multipart:{revision,file_cover:oversized},headers:{origin},maxRedirects:0});
  assert.equal(tooLarge.status(),400);
  assert.match(await tooLarge.text(),/до 5 МБ/);
  await switchTheme(admin,'dark');
  await admin.setViewportSize({width:320,height:820});
  assert.equal(await html(admin).evaluate(el=>el.scrollWidth),320);
  if (process.env.DEMO_DIR) await edit.screenshot({path:join(process.env.DEMO_DIR,'catalog-cover-mobile.png'),animations:'disabled'});
  await change.setInputFiles('public/brand/practico-logo.png');
  await saveCover.click();
  await edit.getByRole('status').filter({hasText:'Обложка обновлена.'}).waitFor();
  assert.equal(new URL(admin.url()).searchParams.get('q'),title);
  const replacement=await thumb.getAttribute('src');
  assert.notEqual(replacement,firstCover);
  assert.equal((await student.request.get(replacement)).headers()['content-type'],'image/png');
  assert.equal((await admin.request.get(firstCover)).status(),404);
  await student.reload();
  assert.ok((await studentCover()).includes(replacement));
  const stale=await admin.request.post(editPath,{form:{revision,remove_cover:'on'},headers:{origin},maxRedirects:0});
  assert.equal(stale.status(),409);
  assert.equal((await admin.request.get(replacement)).status(),200);
  await editor.goto(search);
  assert.equal(await editor.locator('input[name=file_cover]').count(),0);
  const unauthorized=await editor.request.post(editPath,{form:{revision,remove_cover:'on'},headers:{origin},maxRedirects:0});
  assert.equal(unauthorized.status(),404);

  await edit.locator('summary').click();
  await edit.getByLabel('Вернуть обложку по умолчанию').check();
  await saveCover.click();
  await edit.getByRole('status').filter({hasText:'Применена обложка по умолчанию.'}).waitFor();
  assert.equal(await thumb.count(),0);
  assert.equal((await admin.request.get(replacement)).status(),404);
  await student.reload();
  assert.ok(!(await studentCover()).includes(replacement));
  assert.equal((await db.query('SELECT config FROM course_appearance WHERE course_id=$1',[id])).rows[0].config.cover,null);
  console.log('Course catalog covers passed: atomic creation, preview, size and access checks, mobile editing, replacement and reset');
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
    const previousColors={
      mode:null,light:{...palettes.practico.colors,accent:'#1268a8'},dark:{...palettes.night.colors,accent:'#c5a5ff'},
    };
    await client.query('UPDATE "user" SET theme_preferences=$2 WHERE id=$1',[studentId,JSON.stringify(previousColors)]);
    await client.query("INSERT INTO groups(id,name,timezone) VALUES ($1,'Демонстрационная группа','Europe/Moscow')",[groupId]);
    await client.query("INSERT INTO courses(id,title,status,homework_enabled) VALUES ($1,'ИИ в рабочих процессах','published',true),($2,'Практика с AI-агентами','published',false)",[courseId,plainCourse]);
    await client.query("INSERT INTO course_assignments(id,course_id,group_id,status) VALUES ($1,$2,$3,'active'),($4,$5,$3,'active')",[assignment,courseId,groupId,plainAssignment,plainCourse]);
    await client.query('INSERT INTO group_memberships(user_id,group_id) VALUES ($1,$2)',[studentId,groupId]);
  });
  const {id:lesson}=await writeLesson(courseId,null,lessonForm({
    title:'Подготовка рабочего сценария',video:'https://youtu.be/dQw4w9WgXcQ',notes:'Материалы урока',notesFormat:'markdown',quiz:[],
  },''),true);
  await login(admin,process.env.ADMIN_EMAIL,process.env.ADMIN_PASSWORD,'/admin');
  await admin.goto('/admin/profile');
  await admin.getByRole('link',{name:'Оформление',exact:true}).click();
  assert.equal(new URL(admin.url()).pathname,config);
  assert.equal(await style(preview,'--color-accent'),'#005fcc');
  await admin.locator('#color_student_light_accent').fill('#096c56');
  assert.equal(await style(preview,'--color-accent'),'#096c56');
  await shot(admin,'admin-appearance');
  await admin.getByRole('radio',{name:'Темная',exact:true}).check();
  await admin.getByRole('button',{name:'Ночь',exact:true}).click();
  assert.equal(await style(preview,'--color-accent'),'#92bcff');
  assert.equal(await style(admin.locator('html'),'--color-accent'),'#005fcc');
  await admin.locator('#default_student').selectOption('dark');
  await admin.getByRole('radio',{name:'Админка',exact:true}).check();
  await admin.locator('#default_staff').selectOption('dark');
  await admin.locator('#color_staff_dark_accent').fill('#c4a9ff');
  await admin.locator('#color_staff_dark_border').fill('#27364d');
  assert.ok(await preview.locator('[data-look=staff]').isVisible());
  assert.equal(await style(preview,'--color-accent'),'#c4a9ff');
  await admin.getByRole('radio',{name:'Кабинет участника',exact:true}).check();
  await admin.getByRole('radio',{name:'Светлая',exact:true}).check();
  assert.equal(await style(preview,'--color-accent'),'#096c56');
  await admin.getByRole('radio',{name:'Темная',exact:true}).check();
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
  assert.equal(await style(html(admin),'--color-accent'),'#c4a9ff');
  assert.equal(await admin.locator('html').getAttribute('data-motion'),'quiet');
  assert.equal(await style(admin.locator('html'),'--radius-panel'),'28px');
  assert.equal(await admin.locator('section.appearance-card').first().evaluate(el=>el.ownerDocument.defaultView.getComputedStyle(el).borderRadius),'28px');
  await shot(admin,'admin-appearance-night');
  await admin.goto(editorPath+'/lessons/'+lesson);
  await admin.getByRole('heading',{name:'Содержание урока',exact:true}).waitFor();
  assert.equal(await html(admin).getAttribute('data-theme'),'dark');
  await shot(admin,'lesson-builder-dark');
  await admin.goto('/admin/delete/group/'+groupId);
  const confirmDelete=admin.getByRole('button',{name:'Удалить навсегда',exact:true});
  assert.ok(await elementContrast(confirmDelete,'color','background-color')>=4.5);
  await confirmDelete.hover();
  assert.ok(await elementContrast(confirmDelete,'color','background-color')>=4.5);
  const cancelDelete=admin.getByRole('link',{name:'Отмена',exact:true});
  assert.ok(await elementContrast(cancelDelete,'border-top-color','background-color')>=3);
  await admin.goto(config);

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
  await admin.locator('#color_student_dark_text').fill('#192332');
  await admin.getByRole('button',{name:save}).click();
  await admin.getByRole('alert').waitFor();
  assert.match(await admin.getByRole('alert').innerText(),/контрастирует/);
  assert.equal(await admin.locator('[name=revision]').inputValue(),revision);
  assert.equal(await style(admin.locator('html'),'--color-ink'),'#eff5ff');

  await login(editor,emailFor(editorId),password,'/admin');
  assert.equal((await editor.request.get(config)).status(),404);
  assert.equal((await editor.request.get(custom)).status(),404);
  await admin.goto(editorPath);
  await admin.locator('.program-more > summary').click();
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
  await student.goto(program+'/lessons/'+lesson+'?view=video');
  const play=student.locator('.video-play');
  assert.ok(await elementContrast(play.locator('span'),'color','background-color')>=4.5);
  await play.hover();
  assert.ok(await elementContrast(play.locator('svg'),'color','background-color')>=3);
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

  const loginRedirect=await anonymous.request.get(personal,{maxRedirects:0});
  assert.equal(loginRedirect.status(),302);
  assert.equal(new URL(loginRedirect.headers().location,origin).searchParams.get('next'),personal);
  await student.goto('/courses/'+plainAssignment);
  assert.equal(await html(student).getAttribute('data-theme'),'dark');
  await switchTheme(student,'light');
  assert.equal(await style(html(student),'--color-accent'),'#096c56');
  assert.equal(await student.locator('meta[name=theme-color]').getAttribute('content'),'#ffffff');
  await student.reload();
  assert.equal(await html(student).getAttribute('data-theme'),'light');
  assert.equal(await html(admin).getAttribute('data-theme'),'dark');
  await student.getByRole('button',{name:'Меню профиля'}).click();
  assert.equal(await student.getByRole('link',{name:'Моя тема',exact:true}).count(),0);
  await student.keyboard.press('Escape');
  assert.ok(await student.locator('header').getByRole('button',{name:'Включить темную тему'}).isVisible());
  const oldStudentLink=await student.request.get(personal+'?course='+plainAssignment,{maxRedirects:0});
  assert.equal(oldStudentLink.status(),302);
  assert.equal(oldStudentLink.headers().location,'/courses/'+plainAssignment);
  await editor.goto('/admin/profile');
  assert.equal(await editor.getByRole('link',{name:'Моя тема',exact:true}).count(),0);
  await switchTheme(editor,'light');
  assert.equal(await style(html(editor),'--color-accent'),'#005fcc');
  const attemptedPalette=Object.fromEntries(Object.entries(palettes.night.colors).map(([key,value])=>['personal_dark_'+key,value]));
  for (const account of [student,editor]) {
    for (const path of [personal,config+'?edit=account']) {
      const response=await account.request.post(path,{
        form:{action:'save-palette',palette_mode:'dark',...attemptedPalette},headers:{origin},maxRedirects:0,
      });
      assert.equal(response.status(),404);
    }
  }
  await switchTheme(student,'dark');
  assert.equal(await style(html(student),'--color-accent'),'#92bcff');
  assert.equal(await student.locator('html').evaluate(el=>el.scrollWidth),320);
  await shot(student,'header-theme-mobile');
  const anotherDevice=await newPage();
  await login(anotherDevice,emailFor(studentId),password,'/courses');
  assert.equal(await html(anotherDevice).getAttribute('data-theme'),'dark');
  assert.equal(await style(html(anotherDevice),'--color-accent'),'#92bcff');
  const badReturn=await student.request.post(personal,{form:{action:'set-mode',mode:'dark',return_to:'//example.test'},headers:{origin},maxRedirects:0});
  assert.equal(badReturn.status(),303);
  assert.equal(badReturn.headers().location,'/courses');
  const returnTo=program+'?continue=1#lesson';
  const regularForm=await student.request.post(personal,{
    form:{action:'set-mode',mode:'light',return_to:returnTo},headers:{origin},maxRedirects:0,
  });
  assert.equal(regularForm.status(),303);
  assert.equal(regularForm.headers().location,returnTo);
  await student.reload();
  assert.equal(await style(html(student),'--color-accent'),'#096c56');
  await admin.goto('/admin/profile');
  assert.equal(await admin.getByRole('link',{name:'Моя тема',exact:true}).count(),0);
  await admin.getByRole('link',{name:'Оформление',exact:true}).click();
  assert.equal(new URL(admin.url()).pathname,config);
  const oldAdminLink=await admin.request.get(personal,{maxRedirects:0});
  assert.equal(oldAdminLink.status(),302);
  assert.equal(oldAdminLink.headers().location,config+'#account-palettes');
  const dark=admin.locator('[data-personal-palette="dark"]');
  await dark.locator('summary').click();
  await dark.getByLabel('Акцент и кнопки').fill('#c5a5ff');
  await dark.getByRole('button',{name:'Сохранить палитру'}).click();
  await admin.getByText('Палитра сохранена.',{exact:true}).waitFor();
  assert.equal(await style(html(admin),'--color-accent'),'#c5a5ff');
  await switchTheme(admin,'light');
  assert.equal(await style(html(admin),'--color-accent'),'#005fcc');
  await switchTheme(admin,'dark');
  assert.equal(await style(html(admin),'--color-accent'),'#c5a5ff');
  await dark.locator('summary').click();
  await dark.getByRole('button',{name:'Вернуть цвета кабинета'}).click();
  await admin.getByText('Палитра сохранена.',{exact:true}).waitFor();
  assert.equal(await style(html(admin),'--color-accent'),'#c4a9ff');
  assert.equal(await style(html(student),'--color-accent'),'#096c56');
  await checkCatalogCovers();
  console.log('Appearance preview, dark control contrast, admin-only styling, header-only theme switching and persistence, mobile layout and stale edits passed');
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
