import { defaultNavigation, defaultStudentHome, type StudentHome, type StudentNavigation } from './student-appearance.ts';

export const brandArtwork = '/brand/access-folds.webp';
export const brandLogo = '/brand/practico-logo.png';
export const paletteLabels = {
  accent:'Акцент и кнопки', canvas:'Фон кабинета', surface:'Карточки и поля', navigation:'Фон навигации',
  text:'Основной текст', muted:'Вторичный текст', border:'Границы полей', focus:'Фокус клавиатуры',
};
export type Palette = Record<keyof typeof paletteLabels,string>;
export const paletteKeys = Object.keys(paletteLabels) as (keyof Palette)[];
export const themeModes = ['light','dark'] as const;
export const themeAreas = ['student','staff'] as const;
export const themeModeLabels = {light:'Светлая',dark:'Темная'} as const;
export const themeAreaLabels = {student:'Кабинет участника',staff:'Админка'} as const;
export type ThemeMode = typeof themeModes[number];
export type ThemeArea = typeof themeAreas[number];
export type ThemeVariants = Record<ThemeMode,Palette> & {defaultMode:ThemeMode};
export type ThemePalettes = Record<ThemeArea,ThemeVariants>;
export type ThemePreference = Record<ThemeMode,Palette|null> & {mode:ThemeMode|null};
export const defaultThemePreference:ThemePreference = {mode:null,light:null,dark:null};
export const themePreferencePath = '/profile/appearance';

export const palettes = {
  practico: {name:'Practico',colors:{accent:'#005fcc',canvas:'#f4f7fc',surface:'#ffffff',navigation:'#ffffff',text:'#182332',muted:'#566275',border:'#8c98a9',focus:'#5243c3'}},
  sand: {name:'Песок',colors:{accent:'#8d4c23',canvas:'#f7f2eb',surface:'#fffdf8',navigation:'#fdf8f1',text:'#30241c',muted:'#6e594b',border:'#9e8b7c',focus:'#944b29'}},
  forest: {name:'Лес',colors:{accent:'#136950',canvas:'#edf5f0',surface:'#fcfffd',navigation:'#f8fdfa',text:'#17332b',muted:'#486358',border:'#819b8c',focus:'#0d6854'}},
  night: {name:'Ночь',colors:{accent:'#92bcff',canvas:'#101721',surface:'#192332',navigation:'#141e2c',text:'#eff5ff',muted:'#b0bfd4',border:'#738399',focus:'#c4a9ff'}},
} satisfies Record<string,{name:string;colors:Palette}>;

export const coverModes = {art:'Фирменный узор',solid:'Однотонный фон',image:'Свое изображение'} as const;
export const coverPositions = {center:'Центр',top:'Сверху',bottom:'Снизу',left:'Слева',right:'Справа'} as const;
export const densityLabels = {compact:'Компактная',standard:'Стандартная',roomy:'Свободная'} as const;
export type CoverSettings = {mode:keyof typeof coverModes; color:string; position:keyof typeof coverPositions; shade:number};
export type AppearanceTheme = {
  name:string; palette:Palette; density:keyof typeof densityLabels; radius:number; fontSize:number; width:number;
  sidebar:number; motion:boolean; cover:CoverSettings; showLoginArt:boolean; logoPlate:boolean;
  navigation:StudentNavigation; studentHome:StudentHome;
  themes?:ThemePalettes;
};
export type CourseTheme = {
  accent:string|null; cover:CoverSettings|null; navigation:StudentNavigation|null; studentHome:StudentHome|null;
};
export const defaultCover: CoverSettings = {mode:'art',color:'#173456',position:'center',shade:18};
export const defaultTheme: AppearanceTheme = {
  name:'Practico',palette:palettes.practico.colors,density:'standard',radius:22,fontSize:16,width:1240,sidebar:280,
  motion:true,cover:defaultCover,showLoginArt:true,logoPlate:true,
  navigation:defaultNavigation,studentHome:defaultStudentHome,
};
export const defaultCourseTheme: CourseTheme = {accent:null,cover:null,navigation:null,studentHome:null};
export const appearanceRanges = {
  radius:{min:8,max:32,step:1},fontSize:{min:14,max:19,step:1},width:{min:1040,max:1600,step:20},
  sidebar:{min:236,max:332,step:4}, shade:{min:0,max:85,step:1},
};
export const hexPattern = /^#[\da-f]{6}$/iu;

function channels(hex: string) {
  const value = Number.parseInt(hex.slice(1),16);
  return [value >> 16,(value >> 8)&255,value&255];
}
function luminance(hex: string) {
  const linear = channels(hex).map(value => {
    const s = value / 255;
    return s <= .04045 ? s / 12.92 : ((s + .055)/1.055)**2.4;
  });
  return .2126*linear[0]+.7152*linear[1]+.0722*linear[2];
}
export function contrast(a: string,b: string) {
  const [light,dark] = [luminance(a),luminance(b)].sort((x,y)=>y-x);
  return (light+.05)/(dark+.05);
}
function mix(color: string,other: string,amount: number) {
  const rgb = channels(other);
  return '#'+channels(color).map((value,index)=>Math.round(value*(1-amount)+rgb[index]*amount).toString(16).padStart(2,'0')).join('');
}
function readable(color: string,surfaces: string[],text: string,minimum = 4.5) {
  for (let step=0; step<=20; step++) {
    const shade = mix(color,text,step/20);
    if (surfaces.every(surface=>contrast(shade,surface)>=minimum)) return shade;
  }
  return text;
}
function tintForText(surface:string,pigment:string,amount:number,text:string[]) {
  for (let step=5; step>0; step--) {
    const tint = mix(surface,pigment,amount*step/5);
    if (text.every(color=>contrast(color,tint)>=4.5)) return tint;
  }
  return surface;
}
export function foreground(color: string) {
  return contrast(color,'#ffffff')>=contrast(color,'#000000') ? '#ffffff' : '#000000';
}
export function isDark(palette: Palette) {
  return foreground(palette.surface)==='#ffffff';
}
export const paletteMode = (palette:Palette):ThemeMode => isDark(palette) ? 'dark' : 'light';
export const isThemeMode = (value:string|null):value is ThemeMode => value==='light' || value==='dark';
export function themeVariants(theme:AppearanceTheme,area:ThemeArea):ThemeVariants {
  if (theme.themes) return theme.themes[area];
  const defaultMode = paletteMode(theme.palette);
  return {
    light:defaultMode==='light' ? theme.palette : palettes.practico.colors,
    dark:defaultMode==='dark' ? theme.palette : palettes.night.colors,
    defaultMode,
  };
}
export const themeArea = (role:string|undefined):ThemeArea => !role || role==='student' ? 'student' : 'staff';
export const palettePrefix = (area:ThemeArea,mode:ThemeMode) => 'color_'+area+'_'+mode;
export function insufficientText(palette: Palette) {
  const surfaces = [palette.canvas,palette.surface,palette.navigation];
  if (!surfaces.every(surface=>contrast(palette.text,surface)>=4.5)) return 'text';
  if (!surfaces.every(surface=>contrast(palette.muted,surface)>=4.5)) return 'muted';
  return null;
}
export function paletteIssue(palette:Palette,mode?:ThemeMode) {
  const poor = insufficientText(palette);
  if (poor) return {color:poor,message:paletteLabels[poor]+'. Выберите цвет, который контрастирует с фоном кабинета, карточек и меню.'};
  if (mode && paletteMode(palette)!==mode) return {
    color:'surface',message:mode==='dark' ? 'Для темной темы выберите темный фон карточек и полей.' : 'Для светлой темы выберите светлый фон карточек и полей.',
  };
}
const density = {
  compact:{gap:16,pad:20,control:44,section:24},
  standard:{gap:22,pad:28,control:46,section:32},
  roomy:{gap:28,pad:34,control:50,section:42},
};
export function paletteVariables(p: Palette) {
  const isNight = isDark(p);
  const text = [p.text,p.muted];
  const softAccent = tintForText(p.surface,p.accent,isNight ? .17 : .10,text);
  const softFocus = tintForText(p.surface,p.focus,isNight ? .25 : .09,text);
  const softSuccess = tintForText(p.surface,'#2ca965',isNight ? .22 : .105,text);
  const softWarning = tintForText(p.surface,'#fb713f',isNight ? .19 : .105,text);
  const surfaces = [p.surface,p.canvas,p.navigation,softAccent,softFocus,softSuccess,softWarning];
  const onAction = foreground(p.accent);
  const actionHover = mix(p.accent,onAction==='#ffffff' ? '#000000' : '#ffffff',.13);
  const warning = readable(isNight ? '#ffab7c' : '#bb3711',surfaces,p.text);
  const onWarning = foreground(warning);
  return {
    '--color-brand': p.accent===defaultTheme.palette.accent ? '#0080ff' : p.accent,
    '--color-action':readable(p.accent,surfaces,p.text),
    '--color-accent':p.accent,
    '--color-on-action':onAction,
    '--color-action-hover':actionHover,
    '--color-ink':p.text,
    '--ink-blue':readable(mix(p.text,actionHover,.33),surfaces,p.text),
    '--color-muted':p.muted,
    '--color-surface':p.surface,
    '--color-canvas':p.canvas,
    '--color-nav':p.navigation,
    '--color-input':readable(p.border,surfaces,p.text,3),
    '--color-line':p.border+'39',
    '--color-blue-soft':softAccent,
    '--color-violet':readable(p.focus,surfaces,p.text,3),
    '--color-violet-text':readable(p.focus,surfaces,p.text),
    '--color-violet-soft':softFocus,
    '--color-green':readable(isNight ? '#78dea2' : '#268447',surfaces,p.text),
    '--color-green-soft':softSuccess,
    '--color-orange':warning,
    '--color-on-orange':onWarning,
    '--color-orange-hover':mix(warning,onWarning==='#ffffff' ? '#000000' : '#ffffff',.13),
    '--color-orange-soft':softWarning,
  };
}
export function layoutVariables(theme: AppearanceTheme) {
  const sizes = density[theme.density];
  return {
    '--radius-panel':theme.radius+'px',
    '--radius-input':Math.max(7,Math.round(theme.radius*.5))+'px',
    '--radius-button':Math.max(7,Math.round(theme.radius*.55))+'px',
    '--ui-font-size':theme.fontSize+'px',
    '--ui-max-width':theme.width+'px',
    '--ui-sidebar':theme.sidebar+'px',
    '--ui-gap':sizes.gap+'px',
    '--ui-pad':sizes.pad+'px',
    '--ui-control':sizes.control+'px',
    '--ui-section':sizes.section+'px',
  };
}
export function themeVariables(theme:AppearanceTheme) {
  return {...paletteVariables(theme.palette),...layoutVariables(theme)};
}
export function coverVariables(cover: CoverSettings,image?: string) {
  const solid = cover.mode==='solid';
  const tint = solid ? cover.color : readable(cover.color,['#ffffff'],'#000000',9);
  return {
    '--cover-image':solid ? 'none' : image && cover.mode==='image' ? 'url("'+image+'")' : 'url("'+brandArtwork+'")',
    '--cover-position':cover.position,
    '--cover-blend':cover.mode==='art' ? 'normal, luminosity' : 'normal, normal',
    '--cover-color':tint,
    '--cover-ink':solid ? foreground(tint) : '#ffffff',
    '--cover-shade':cover.shade+'%',
  };
}
export function resolveCourseTheme(platform: AppearanceTheme,course: CourseTheme) {
  return {
    ...platform,
    palette:{...platform.palette,accent:course.accent ?? platform.palette.accent},
    cover:course.cover ?? platform.cover,
    navigation:course.navigation ?? platform.navigation,
    studentHome:course.studentHome ?? platform.studentHome,
  };
}
export const assetUrl = (id: string|undefined) => id ? '/appearance-assets/'+id : undefined;
