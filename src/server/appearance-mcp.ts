import type { McpServer } from '@modelcontextprotocol/server';
import { Buffer } from 'node:buffer';
import { z } from 'zod';
import { appearanceScope, contentScope } from './auth.ts';
import {
  appearanceSlots, coverConfig, getCourseAppearances, getPlatformAppearance, menuItemConfig, navigationOptions,
  checkPersonalPalette, getThemePreference, platformConfig, saveCourseAppearance, savePlatformAppearance, saveThemePreference, studentHomeConfig,
} from './appearance.ts';
import { origin } from './config.ts';
import { toolResult } from './mcp-result.ts';
import { FieldError } from './validation.ts';
import {
  appearanceRanges, coverModes, coverPositions, defaultTheme, densityLabels, paletteMode, palettes, resolveCourseTheme,
  themeAreas, themeAreaLabels, themeModeLabels, themeModes, themeVariants, type ThemeVariants,
  type AppearanceTheme, type CourseTheme,
} from '../lib/appearance.ts';
import {
  homeLabels, homeLayouts, homeworkPlacements, menuDensities, menuIcons, menuKeys, menuLabels, menuPositions, menuStyles,
  type StudentNavigation,
} from '../lib/student-appearance.ts';

const unique = (items:readonly string[]) => new Set(items).size===items.length;
const revision = z.union([z.uuid(),z.literal('')]).describe('revision из get_appearance. Пустая строка для курса до первой настройки.');
const courseId = z.uuid();
const coverPatch = coverConfig.partial();
const itemPatch = menuItemConfig.partial().required({id:true});
const navigationPatch = navigationOptions.partial().extend({
  order:z.array(z.enum(menuKeys)).min(1).max(menuKeys.length).refine(unique,'Повторяющиеся пункты в порядке.').optional()
    .describe('Пункты в желаемом порядке. Остальные сохраняют взаимный порядок и идут следом.'),
  items:z.array(itemPatch).min(1).max(menuKeys.length).refine(items=>unique(items.map(item=>item.id)),'У каждого пункта должен быть один набор правок.').optional()
    .describe('Изменения пунктов по id. visible меняет видимость в меню, icon=none убирает иконку.'),
});
const homePatch = studentHomeConfig.partial();
const palettePatch = platformConfig.shape.palette.partial();
const variantsPatch = z.strictObject({defaultMode:z.enum(themeModes),light:palettePatch,dark:palettePatch}).partial();
const platformPatch = platformConfig.omit({cover:true,palette:true,navigation:true,studentHome:true,logoPlate:true,themes:true}).partial().extend({
  preset:z.enum(['practico','sand','forest','night']).optional().describe('Выбирает готовую палитру. При раздельных настройках относится к кабинету участника.'),
  palette:palettePatch.optional().describe('Обновляет обычную палитру. При раздельных настройках меняет тему по умолчанию в кабинете участника.'),
  themes:z.strictObject({student:variantsPatch,staff:variantsPatch}).partial().optional()
    .describe('Раздельные темы. student для кабинета участника, staff для управления. light и dark принимают отдельные правки цветов, defaultMode задает режим кабинета.'),
  cover:coverPatch.optional(),
  logoPlate:z.boolean().optional(),
  navigation:navigationPatch.optional(),
  studentHome:homePatch.optional(),
});
const coursePatch = z.strictObject({
  accent:platformConfig.shape.palette.shape.accent.nullable().optional(),
  cover:coverPatch.nullable().optional(),
  navigation:navigationPatch.nullable().optional(),
  studentHome:homePatch.nullable().optional(),
}).describe('null возвращает наследование у указанной настройки курса.');
const slots = Object.keys(appearanceSlots) as (keyof typeof appearanceSlots)[];
const maxImageBytes = Math.max(...slots.map(slot=>appearanceSlots[slot].limit))*1024*1024;
const maxImageBase64 = Math.ceil(maxImageBytes/3)*4;
export const appearanceRequestLimit = maxImageBase64 + 128*1024;
const options = {
  defaults:defaultTheme,palettes, dimensions:appearanceRanges, densities:densityLabels, covers:{modes:coverModes,positions:coverPositions},
  themes:{areas:themeAreaLabels,modes:themeModeLabels,defaults:{student:themeVariants(defaultTheme,'student'),staff:themeVariants(defaultTheme,'staff')}},
  navigation:{items:menuLabels,icons:menuIcons,positions:menuPositions,styles:menuStyles,densities:menuDensities,homeworkPlacements},
  studentHome:{layouts:homeLayouts,blocks:homeLabels},
  images:{formats:['PNG','JPEG','WebP'],slots:appearanceSlots,encoding:'base64'},
};

function patchVariants(base:ThemeVariants,changes:z.infer<typeof variantsPatch>):ThemeVariants {
  return {...base,...changes,light:{...base.light,...changes.light},dark:{...base.dark,...changes.dark}};
}

function updateNavigation(previous:StudentNavigation,patch:z.infer<typeof navigationPatch>):StudentNavigation {
  const {order,items,...settings} = patch;
  const ordered = order
    ? [...order,...previous.items.map(item=>item.id).filter(id=>!order.includes(id))]
    : previous.items.map(item=>item.id);
  return {...previous,...settings,items:ordered.map(id=>({
    ...previous.items.find(item=>item.id===id)!,
    ...items?.find(item=>item.id===id),
  }))};
}

function formFor(expectedRevision:string) {
  const form = new FormData();
  form.set('revision',expectedRevision);
  return form;
}

async function courseAppearance(id:string) {
  const appearance = (await getCourseAppearances([id])).get(id);
  if (!appearance) throw new FieldError('Курс недоступен.');
  return appearance;
}

const assetLink = (id:string) => origin+'/appearance-assets/'+id;
const settingsUrl = (id?:string) => origin+(id ? '/admin/courses/'+id+'/appearance' : '/admin/appearance');
async function appearanceSnapshot(id?:string) {
  const platform = await getPlatformAppearance();
  if (id) {
    const course = await courseAppearance(id);
    return {
      courseId:id,revision:course.revision,settingsUrl:settingsUrl(id),overrides:course.theme,
      theme:resolveCourseTheme(platform.theme,course.theme),
      coverImage:course.image ? assetLink(course.image) : null,
    };
  }
  return {revision:platform.revision,settingsUrl:settingsUrl(),theme:{...platform.theme,themes:{
    student:themeVariants(platform.theme,'student'),staff:themeVariants(platform.theme,'staff'),
  }},
    assets:Object.fromEntries(Object.entries(platform.assets).map(([slot,id])=>[slot,assetLink(id)]))};
}

const readOnly = {readOnlyHint:true,destructiveHint:false,openWorldHint:false};
const mutate = {readOnlyHint:false,destructiveHint:true,openWorldHint:false};
const oauth = {securitySchemes:[{type:'oauth2',scopes:[contentScope,appearanceScope]}]};

export const appearanceInstructions = ' Для оформления кабинета или курса сначала вызови get_appearance и get_appearance_options. При просьбе показать или предложить оформление используй команды чтения. По запросу на применение передавай только нужные изменения и revision текущего состояния. Для светлой или темной палитры укажи нужный кабинет и режим через changes.themes.student или changes.themes.staff. Верни ссылку settingsUrl для визуальной проверки.';

export function registerAppearanceTools(server:McpServer,adminId:string) {
  server.registerTool('get_admin_theme',{
    description:'Прочитать собственный режим темы администратора и две личные палитры. Значение null означает наследование.',
    inputSchema:z.strictObject({}),_meta:oauth,annotations:readOnly,
  },()=>toolResult(()=>getThemePreference(adminId)));
  server.registerTool('set_admin_theme',{
    description:'Выбрать свой светлый или темный режим либо настроить личную палитру режима. Передайте null для возврата к настройкам платформы.',
    inputSchema:z.strictObject({change:z.discriminatedUnion('setting',[
      z.strictObject({setting:z.literal('mode'),value:z.enum(themeModes).nullable()}),
      z.strictObject({setting:z.enum(themeModes),value:platformConfig.shape.palette.nullable()}),
    ])}),_meta:oauth,annotations:mutate,
  },({change})=>toolResult(async()=>{
    if (change.setting!=='mode' && change.value) checkPersonalPalette(change.value,change.setting);
    if (!await saveThemePreference(adminId,change.setting,change.value)) throw new FieldError('Профиль недоступен.');
    return getThemePreference(adminId);
  }));
  server.registerTool('get_appearance_options',{
    description:'Посмотреть палитры, ограничения, варианты меню и блоков программы, форматы изображений в оформлении Practico.',
    inputSchema:z.strictObject({}),_meta:oauth,annotations:readOnly,
  },()=>toolResult(async()=>options));
  server.registerTool('get_appearance',{
    description:'Прочитать оформление кабинета или курса, включая порядок и параметры меню и блоки программы. Для курса вернет наследование и итоговые настройки. Сохрани revision для следующей правки.',
    inputSchema:z.strictObject({courseId:courseId.optional()}),_meta:oauth,annotations:readOnly,
  },({courseId:id})=>toolResult(()=>appearanceSnapshot(id)));
  server.registerTool('update_platform_appearance',{
    description:'Сохранить светлую или темную тему для кабинета участника или админки, а также настройки логотипа, обложки, меню и блоков программы. Используй get_appearance и get_appearance_options.',
    inputSchema:z.strictObject({revision,changes:platformPatch}),_meta:oauth,annotations:mutate,
  },({revision,changes})=>toolResult(async()=>{
    if (!Object.keys(changes).length) throw new FieldError('Укажите хотя бы одно изменение.');
    const {preset,palette,cover,navigation,studentHome,themes:themeChanges,...fields} = changes;
    const {theme} = await getPlatformAppearance();
    const next:AppearanceTheme = {
      ...theme,...fields,
      palette:{...(preset ? palettes[preset].colors : theme.palette),...palette},
      cover:{...theme.cover,...cover},
      navigation:navigation ? updateNavigation(theme.navigation,navigation) : theme.navigation,
      studentHome:{...theme.studentHome,...studentHome},
    };
    if (theme.themes || themeChanges) {
      const themes = {student:themeVariants(theme,'student'),staff:themeVariants(theme,'staff')};
      if (preset || palette) {
        const mode = preset ? paletteMode(palettes[preset].colors) : themes.student.defaultMode;
        themes.student = {...themes.student,defaultMode:mode,[mode]:{...(preset ? palettes[preset].colors : themes.student[mode]),...palette}};
      }
      for (const area of themeAreas) themes[area] = patchVariants(themes[area],themeChanges?.[area] ?? {});
      next.themes = themes;
      next.palette = themes.student[themes.student.defaultMode];
    }
    await savePlatformAppearance(next,formFor(revision));
    return appearanceSnapshot();
  }));
  server.registerTool('update_course_appearance',{
    description:'Изменить акцент, обложку, меню или блоки программы отдельного курса. Передай null для конкретного поля, чтобы оно снова наследовалось от кабинета. Настройки применятся сразу после сохранения.',
    inputSchema:z.strictObject({courseId,revision,changes:coursePatch}),_meta:oauth,annotations:mutate,
  },({courseId:id,revision,changes})=>toolResult(async()=>{
    if (!Object.keys(changes).length) throw new FieldError('Укажите хотя бы одно изменение.');
    const [course,platform] = await Promise.all([courseAppearance(id),getPlatformAppearance()]);
    const current = resolveCourseTheme(platform.theme,course.theme);
    const {accent,cover,navigation,studentHome} = changes;
    const next:CourseTheme = {...course.theme};
    if (accent!==undefined) next.accent=accent;
    if (cover!==undefined) next.cover=cover ? {...current.cover,...cover} : null;
    if (navigation!==undefined) next.navigation=navigation ? updateNavigation(current.navigation,navigation) : null;
    if (studentHome!==undefined) next.studentHome=studentHome ? {...current.studentHome,...studentHome} : null;
    if (!await saveCourseAppearance(id,next,formFor(revision))) throw new FieldError('Курс недоступен.');
    return appearanceSnapshot(id);
  }));
  server.registerTool('set_appearance_image',{
    description:'Загрузить или убрать логотип, иконку вкладки, иллюстрацию входа или обложку. Для отдельного курса укажи courseId и slot=cover. Передай содержимое PNG, JPEG или WebP в base64 либо null для удаления. Загруженная обложка сразу становится активной.',
    inputSchema:z.strictObject({
      courseId:courseId.optional(),revision,slot:z.enum(slots),
      base64:z.base64().max(maxImageBase64).nullable(),
    }),_meta:oauth,annotations:mutate,
  },({courseId:id,revision,slot,base64})=>toolResult(async()=>{
    if (id && slot!=='cover') throw new FieldError('Для курса можно загрузить только обложку.');
    const form = formFor(revision);
    if (base64===null) form.set('remove_'+slot,'1');
    else {
      const bytes = Buffer.from(base64,'base64');
      if (bytes.length > appearanceSlots[slot].limit*1024*1024) throw new FieldError('Размер изображения превышает лимит для этой настройки.');
      form.set('file_'+slot,new File([new Uint8Array(bytes)],'image'));
    }
    const platform = await getPlatformAppearance();
    if (id) {
      const course = await courseAppearance(id);
      const next:CourseTheme = {...course.theme};
      if (base64!==null) next.cover={...(course.theme.cover ?? platform.theme.cover),mode:'image'};
      if (!await saveCourseAppearance(id,next,form)) throw new FieldError('Курс недоступен.');
    } else {
      const next:AppearanceTheme = {...platform.theme};
      if (base64!==null && slot==='cover') next.cover={...next.cover,mode:'image'};
      if (base64!==null && slot==='login') next.showLoginArt=true;
      await savePlatformAppearance(next,form);
    }
    return appearanceSnapshot(id);
  }));
}
