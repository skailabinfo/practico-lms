import { Buffer } from 'node:buffer';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import type { Identity } from './auth.ts';
import { db, transaction } from './db.ts';
import { activeAssignment } from './teaching.ts';
import { field, FieldError, readText } from './validation.ts';
import {
  appearanceRanges, coverModes, coverPositions, defaultCover, defaultCourseTheme, defaultTheme,
  hexPattern, insufficientText, paletteLabels, type AppearanceTheme, type CourseTheme, type Palette,
} from '../lib/appearance.ts';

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
const paletteKeys = Object.keys(paletteLabels) as (keyof Palette)[];
const palette = z.strictObject(Object.fromEntries(paletteKeys.map(key=>[key,color])) as Record<keyof Palette,typeof color>);
const cover = z.strictObject({
  mode:z.enum(['art','solid','image']),
  color,
  position:z.enum(['center','top','bottom','left','right']),
  shade:number('shade'),
});
const platformConfig = z.strictObject({
  name:z.string().trim().min(1).max(64),palette,density:z.enum(['compact','standard','roomy']),radius:number('radius'),
  fontSize:number('fontSize'),width:number('width'),sidebar:number('sidebar'),motion:z.boolean(),
  cover,showLoginArt:z.boolean(),logoPlate:z.boolean().default(true),
});
const courseConfig = z.strictObject({accent:color.nullable(),cover:cover.nullable()});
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
     LEFT JOIN appearance_assets a ON a.course_id=c.id AND a.slot='cover' WHERE c.id=ANY($1::uuid[])`,[ids],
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

export function readPlatformTheme(form:FormData):AppearanceTheme {
  const values = {
    name:readText(form,'name','Название кабинета',64),
    palette:Object.fromEntries(paletteKeys.map(key=>[key,field(form,'color_'+key)])),
    density:field(form,'density'),radius:Number(field(form,'radius')),fontSize:Number(field(form,'fontSize')),
    width:Number(field(form,'width')),sidebar:Number(field(form,'sidebar')),motion:form.has('motion'),
    showLoginArt:form.has('show_login_art'),logoPlate:form.has('logo_plate'),cover:readCover(form),
  };
  const parsed = platformConfig.safeParse(values);
  if (!parsed.success) throw new FieldError('Проверьте цвета, размеры и настройки оформления.');
  return parsed.data;
}

export function readCourseTheme(form:FormData):CourseTheme {
  const parsed = courseConfig.safeParse({
    accent:form.has('own_accent') ? field(form,'color_accent') : null,
    cover:form.has('own_cover') ? readCover(form) : null,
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
      if (!file.size || file.size>spec.limit*1024*1024) throw new FieldError(spec.label+'. Загрузите файл до '+spec.limit+' МБ.');
      const bytes = Buffer.from(await file.arrayBuffer());
      const mime = mimeType(bytes);
      if (!mime) throw new FieldError(spec.label+'. Выберите файл PNG, JPEG или WebP.');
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
  const poorContrast = insufficientText(theme.palette);
  if (poorContrast) {
    throw new FieldError(paletteLabels[poorContrast]+'. Выберите цвет, который контрастирует с фоном кабинета, карточек и меню.','color_'+poorContrast);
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

export async function saveCourseAppearance(courseId:string,theme:CourseTheme,form:FormData) {
  const images = await readUploads(form,['cover']);
  const settings = images.some(change=>'remove' in change) && theme.cover?.mode==='image'
    ? {...theme,cover:{...theme.cover,mode:defaultCover.mode}} : theme;
  return transaction(async client=>{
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
  });
}

export async function appearanceAsset(id:string,user:Identity|null) {
  return (await db.query<{course_id:string|null;mime_type:string;bytes:Buffer}>(
    `SELECT asset.course_id,asset.mime_type,asset.bytes FROM appearance_assets asset WHERE asset.id=$1 AND (
       asset.course_id IS NULL OR $2::text IN ('admin','editor') OR EXISTS (
         SELECT 1 FROM course_assignments a JOIN courses c ON c.id=a.course_id JOIN groups g ON g.id=a.group_id
         WHERE c.id=asset.course_id AND ${activeAssignment} AND (
           ($2='student' AND EXISTS (SELECT 1 FROM group_memberships m WHERE m.group_id=g.id AND m.user_id=$3 AND m.revoked_at IS NULL))
           OR ($2='teacher' AND EXISTS (SELECT 1 FROM teaching_assignments t WHERE t.assignment_id=a.id AND t.teacher_id=$3))
         )
       )
     )`,[id,user?.role ?? null,user?.id ?? null],
  )).rows[0];
}
