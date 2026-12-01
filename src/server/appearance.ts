import { Buffer } from 'node:buffer';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import type { Identity } from './auth.ts';
import { db, transaction } from './db.ts';
import { activeAssignment } from './teaching.ts';
import { field, FieldError, readText } from './validation.ts';
import {
  appearanceRanges, coverModes, coverPositions, defaultCover, defaultCourseTheme, defaultTheme,
  defaultThemePreference, hexPattern, paletteIssue, paletteKeys, palettePrefix, themeAreas,
  themeModeLabels, themeModes, themeAreaLabels, type AppearanceTheme, type CourseTheme, type Palette, type ThemeMode,
  type ThemePreference,
} from '../lib/appearance.ts';

import {
  defaultNavigation, defaultStudentHome, homeLabels, homeLayouts, homeworkPlacements, menuDensities,
  menuIcons, menuKeys, menuPositions, menuStyles, type StudentHome,
} from '../lib/student-appearance.ts';

export const appearanceSlots = {
  logo:{label:'Логотип',limit:2},
  favicon:{label:'Иконка вкладки',limit:1},
  login:{label:'Изображение на входе',limit:5},
  cover:{label:'Изображение обложки',limit:5},
} as const;
export type AssetSlot = keyof typeof appearanceSlots;
type Assets = Partial<Record<AssetSlot,string>>;
export type PlatformAppearance = {theme:AppearanceTheme; revision:string; assets:Assets};
export type CourseAppearance = {theme:CourseTheme; revision:string; image?:string};
type Upload = {slot:AssetSlot; mime:string; bytes:Buffer} | {slot:AssetSlot; remove:true};

const color = z.string().regex(hexPattern).transform(value=>value.toLowerCase());
const number = (key:keyof typeof appearanceRanges) => z.number().int().min(appearanceRanges[key].min).max(appearanceRanges[key].max);
const palette = z.strictObject(Object.fromEntries(paletteKeys.map(key=>[key,color])) as Record<keyof Palette,typeof color>);
const mode = z.enum(themeModes);
const variants = z.strictObject({defaultMode:mode,light:palette,dark:palette});
const themes = z.strictObject({student:variants,staff:variants});
const personalThemeConfig = z.strictObject({
  mode:mode.nullable().default(null),light:palette.nullable().default(null),dark:palette.nullable().default(null),
});
export const coverConfig = z.strictObject({
  mode:z.enum(['art','solid','image']),
  color,
  position:z.enum(['center','top','bottom','left','right']),
  shade:number('shade'),
});
const keys = <T extends object>(options:T) => Object.keys(options) as (Extract<keyof T,string>)[];
export const navigationOptions = z.strictObject({
  position:z.enum(keys(menuPositions)),style:z.enum(keys(menuStyles)),density:z.enum(keys(menuDensities)),
  showIcons:z.boolean(),expandProgram:z.boolean(),homeworkPlacement:z.enum(keys(homeworkPlacements)),
});
export const menuItemConfig = z.strictObject({
  id:z.enum(menuKeys),label:z.string().trim().min(1).max(48),visible:z.boolean(),icon:z.enum(keys(menuIcons)),
});
export const navigationConfig = navigationOptions.extend({
  items:z.array(menuItemConfig).length(menuKeys.length).refine(items=>new Set(items.map(item=>item.id)).size===menuKeys.length,
    'Каждый пункт меню должен быть указан один раз.'),
});
const homeFields = Object.fromEntries(keys(homeLabels).map(key=>[key,z.boolean()])) as Record<keyof typeof homeLabels,z.ZodBoolean>;
export const studentHomeConfig = z.strictObject({layout:z.enum(keys(homeLayouts)),...homeFields});
export const platformConfig = z.strictObject({
  name:z.string().trim().min(1).max(64),palette,density:z.enum(['compact','standard','roomy']),radius:number('radius'),
  fontSize:number('fontSize'),width:number('width'),sidebar:number('sidebar'),motion:z.boolean(),
  cover:coverConfig,showLoginArt:z.boolean(),logoPlate:z.boolean().default(true),
  navigation:navigationConfig.default(defaultNavigation),studentHome:studentHomeConfig.default(defaultStudentHome),
  themes:themes.optional(),
});
export const courseConfig = z.strictObject({
  accent:color.nullable(),cover:coverConfig.nullable(),
  navigation:navigationConfig.nullable().default(null),studentHome:studentHomeConfig.nullable().default(null),
});
const settingsConflict = 'Настройки уже изменились. Обновите страницу перед сохранением.';

export async function getPlatformAppearance():Promise<PlatformAppearance> {
  const {rows:[entry]} = await db.query<{config:unknown;revision:string;assets:Assets}>(
    `SELECT p.config,p.revision,(SELECT COALESCE(jsonb_object_agg(slot,id),'{}'::jsonb)
     FROM appearance_assets WHERE course_id IS NULL) AS assets FROM platform_appearance p WHERE p.singleton`,
  );
  const parsed = platformConfig.safeParse(entry?.config);
  return {theme:parsed.success ? parsed.data : defaultTheme,revision:entry?.revision ?? '',assets:entry?.assets ?? {}};
}

export async function getCourseAppearances(ids:string[]) {
  if (!ids.length) return new Map<string,CourseAppearance>();
  const {rows} = await db.query<{id:string;config:unknown;revision:string|null;image:string|null}>(
    `SELECT c.id,s.config,s.revision,a.id AS image FROM courses c
     LEFT JOIN course_appearance s ON s.course_id=c.id
     LEFT JOIN appearance_assets a ON a.course_id=c.id AND a.slot='cover' WHERE c.id=ANY($1::uuid[]) AND c.status<>'archived'`,[ids],
  );
  return new Map<string,CourseAppearance>(rows.map(row=>{
    const parsed = courseConfig.safeParse(row.config);
    return [row.id,{theme:parsed.success ? parsed.data : defaultCourseTheme,revision:row.revision ?? '',image:row.image ?? undefined}];
  }));
}

function readCover(form:FormData) {
  const mode = field(form,'cover_mode');
  const position = field(form,'cover_position');
  if (!Object.hasOwn(coverModes,mode) || !Object.hasOwn(coverPositions,position)) throw new FieldError('Выберите вид и положение обложки.');
  return {mode,position,color:field(form,'cover_color'),shade:Number(field(form,'cover_shade'))};
}

function readNavigation(form:FormData) {
  const items = form.getAll('nav_order').map(raw=>{
    const id = String(raw);
    return {id,label:field(form,'nav_label_'+id),visible:form.has('nav_visible_'+id),icon:field(form,'nav_icon_'+id)};
  });
  const parsed = navigationConfig.safeParse({
    position:field(form,'nav_position'),style:field(form,'nav_style'),density:field(form,'nav_density'),
    showIcons:form.has('nav_icons'),expandProgram:form.has('nav_expand'),homeworkPlacement:field(form,'nav_homework'),items,
  });
  if (!parsed.success) throw new FieldError('Проверьте настройки и названия пунктов меню.','navigation');
  return parsed.data;
}

function readStudentHome(form:FormData):StudentHome {
  const parsed = studentHomeConfig.safeParse({
    layout:field(form,'home_layout'),...Object.fromEntries(keys(homeLabels).map(key=>[key,form.has('home_'+key)])),
  });
  if (!parsed.success) throw new FieldError('Выберите вид страницы программы.','studentHome');
  return parsed.data;
}

const paletteValues = (form:FormData,prefix:string) => Object.fromEntries(paletteKeys.map(key=>[key,field(form,prefix+'_'+key)]));

function checkedPalette(colors:Palette,prefix:string,mode?:ThemeMode,context = '') {
  const issue = paletteIssue(colors,mode);
  if (issue) throw new FieldError(context+issue.message,prefix+'_'+issue.color);
}

export function readPlatformTheme(form:FormData,initial:AppearanceTheme):AppearanceTheme {
  const submittedThemes = form.has('default_student') ? Object.fromEntries(themeAreas.map(area=>[area,{
    defaultMode:field(form,'default_'+area),
    light:paletteValues(form,palettePrefix(area,'light')),dark:paletteValues(form,palettePrefix(area,'dark')),
  }])) : initial.themes;
  const values = {
    name:readText(form,'name','Название кабинета',64),
    palette:submittedThemes ? initial.palette : paletteValues(form,'color'),
    themes:submittedThemes,
    density:field(form,'density'),radius:Number(field(form,'radius')),fontSize:Number(field(form,'fontSize')),
    width:Number(field(form,'width')),sidebar:Number(field(form,'sidebar')),motion:form.has('motion'),
    showLoginArt:form.has('show_login_art'),logoPlate:form.has('logo_plate'),cover:readCover(form),
    navigation:form.has('nav_position') ? readNavigation(form) : initial.navigation,
    studentHome:form.has('home_layout') ? readStudentHome(form) : initial.studentHome,
  };
  const parsed = platformConfig.safeParse(values);
  if (!parsed.success) throw new FieldError('Проверьте цвета, размеры и настройки оформления.');
  const draft = parsed.data;
  return draft.themes ? {...draft,palette:draft.themes.student[draft.themes.student.defaultMode]} : draft;
}

export function readCourseTheme(form:FormData,initial:CourseTheme):CourseTheme {
  const parsed = courseConfig.safeParse({
    accent:form.has('own_accent') ? field(form,'color_accent') : null,
    cover:form.has('own_cover') ? readCover(form) : null,
    navigation:form.has('nav_position') ? form.has('own_navigation') ? readNavigation(form) : null : initial.navigation,
    studentHome:form.has('home_layout') ? form.has('own_home') ? readStudentHome(form) : null : initial.studentHome,
  });
  if (!parsed.success) throw new FieldError('Проверьте акцент и параметры обложки.');
  return parsed.data;
}

function mimeType(bytes:Buffer) {
  if (bytes.length<24) return null;
  if (bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return 'image/jpeg';
  if (bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP') return 'image/webp';
  return null;
}

async function readUploads(form:FormData,slots:AssetSlot[]) {
  const changes:Upload[] = [];
  for (const slot of slots) {
    const file = form.get('file_'+slot);
    const spec = appearanceSlots[slot];
    if (file instanceof File && file.name) {
      if (!file.size || file.size>spec.limit*1024*1024) throw new FieldError(spec.label+'. Загрузите файл до '+spec.limit+' МБ.','file_'+slot);
      const bytes = Buffer.from(await file.arrayBuffer());
      const mime = mimeType(bytes);
      if (!mime) throw new FieldError(spec.label+'. Выберите файл PNG, JPEG или WebP.','file_'+slot);
      changes.push({slot,mime,bytes});
    } else if (form.has('remove_'+slot)) {
      changes.push({slot,remove:true});
    }
  }
  return changes;
}

async function applyUploads(client:PoolClient,courseId:string|null,changes:Upload[]) {
  for (const change of changes) {
    if ('remove' in change) {
      await client.query('DELETE FROM appearance_assets WHERE course_id IS NOT DISTINCT FROM $1::uuid AND slot=$2',[courseId,change.slot]);
    } else {
      await client.query(
        `INSERT INTO appearance_assets(course_id,slot,mime_type,bytes) VALUES ($1,$2,$3,$4)
         ON CONFLICT (course_id,slot) DO UPDATE SET id=gen_random_uuid(),mime_type=EXCLUDED.mime_type,bytes=EXCLUDED.bytes`,
        [courseId,change.slot,change.mime,change.bytes],
      );
    }
  }
}

async function ensureCover(client:PoolClient,courseId:string|null,settings:AppearanceTheme['cover']|null) {
  if (settings?.mode !== 'image') return;
  const saved = await client.query(
    "SELECT 1 FROM appearance_assets WHERE course_id IS NOT DISTINCT FROM $1::uuid AND slot='cover'",[courseId],
  );
  if (!saved.rowCount) throw new FieldError('Загрузите изображение для своей обложки.','file_cover');
}

export async function savePlatformAppearance(theme:AppearanceTheme,form:FormData) {
  if (theme.themes) {
    for (const area of themeAreas) {
      for (const mode of themeModes) {
        checkedPalette(theme.themes[area][mode],palettePrefix(area,mode),mode,
          themeAreaLabels[area]+' · '+themeModeLabels[mode]+' тема. ');
      }
    }
  } else {
    checkedPalette(theme.palette,'color');
  }
  const images = await readUploads(form,Object.keys(appearanceSlots) as AssetSlot[]);
  const settings = images.some(change=>change.slot==='cover' && 'remove' in change) && theme.cover.mode==='image'
    ? {...theme,cover:{...theme.cover,mode:defaultCover.mode}} : theme;
  return transaction(async client=>{
    const updated = await client.query(
      `UPDATE platform_appearance SET config=$1,revision=gen_random_uuid() WHERE singleton AND revision::text=$2`,
      [JSON.stringify(settings),field(form,'revision')],
    );
    if (!updated.rowCount) throw new FieldError(settingsConflict,'revision');
    await applyUploads(client,null,images);
    await ensureCover(client,null,settings.cover);
  });
}

export function readThemePreferences(stored:unknown):ThemePreference {
  const parsed = personalThemeConfig.safeParse(stored);
  return parsed.success ? parsed.data : defaultThemePreference;
}

export async function getThemePreference(userId:string) {
  const {rows:[user]}=await db.query<{theme_preferences:unknown}>(
    'SELECT theme_preferences FROM "user" WHERE id=$1 AND activated_at IS NOT NULL',[userId],
  );
  if (!user) throw new FieldError('Профиль недоступен.');
  return readThemePreferences(user.theme_preferences);
}

export function readPersonalPalette(form:FormData,mode:ThemeMode) {
  const prefix = 'personal_'+mode;
  const parsed = palette.safeParse(paletteValues(form,prefix));
  if (!parsed.success) throw new FieldError('Проверьте цвета палитры.',prefix);
  return parsed.data;
}

export function checkPersonalPalette(colors:Palette,mode:ThemeMode) {
  checkedPalette(colors,'personal_'+mode,mode);
}

export async function saveThemePreference<K extends keyof ThemePreference>(userId:string,key:K,value:ThemePreference[K]) {
  const result = await db.query(
    `UPDATE "user" SET theme_preferences=jsonb_set(theme_preferences,ARRAY[$2]::text[],$3::jsonb)
     WHERE id=$1 AND activated_at IS NOT NULL AND ($2='mode' OR role='admin')`,
    [userId,key,JSON.stringify(value)],
  );
  return Boolean(result.rowCount);
}

export async function saveCourseAppearance(courseId:string,theme:CourseTheme,form:FormData,connection?:PoolClient) {
  const images = await readUploads(form,['cover']);
  const settings = images.some(change=>'remove' in change) && theme.cover?.mode==='image'
    ? {...theme,cover:{...theme.cover,mode:defaultCover.mode}} : theme;
  const save = async (client:PoolClient)=>{
    const course = await client.query("SELECT id FROM courses WHERE id=$1 AND status<>'archived' FOR NO KEY UPDATE",[courseId]);
    if (!course.rowCount) return false;
    const {rows:[saved]} = await client.query<{revision:string}>('SELECT revision FROM course_appearance WHERE course_id=$1',[courseId]);
    if (field(form,'revision')!==(saved?.revision ?? '')) throw new FieldError(settingsConflict,'revision');
    await client.query(
      `INSERT INTO course_appearance(course_id,config) VALUES ($1,$2)
       ON CONFLICT (course_id) DO UPDATE SET config=EXCLUDED.config,revision=gen_random_uuid()`,
      [courseId,JSON.stringify(settings)],
    );
    await applyUploads(client,courseId,images);
    await ensureCover(client,courseId,settings.cover);
    return true;
  };
  return connection ? save(connection) : transaction(save);
}

export async function appearanceAsset(id:string,user:Identity|null) {
  return (await db.query<{course_id:string|null;mime_type:string;bytes:Buffer}>(
    `SELECT asset.course_id,asset.mime_type,asset.bytes FROM appearance_assets asset WHERE asset.id=$1 AND (
       asset.course_id IS NULL OR $2::text IN ('admin','editor') OR ($2='teacher' AND EXISTS (
         SELECT 1 FROM course_managers cm JOIN courses c ON c.id=cm.course_id
         WHERE cm.course_id=asset.course_id AND cm.teacher_id=$3 AND c.status<>'archived'
       )) OR EXISTS (
         SELECT 1 FROM course_assignments a JOIN courses c ON c.id=a.course_id JOIN groups g ON g.id=a.group_id
         WHERE c.id=asset.course_id AND ${activeAssignment} AND (
           ($2='student' AND EXISTS (SELECT 1 FROM group_memberships m WHERE m.group_id=g.id AND m.user_id=$3 AND m.revoked_at IS NULL AND membership_includes_assignment(m,a.id)))
           OR ($2='teacher' AND EXISTS (SELECT 1 FROM teaching_assignments t WHERE t.assignment_id=a.id AND t.teacher_id=$3))
         )
       )
     )`,[id,user?.role ?? null,user?.id ?? null],
  )).rows[0];
}
