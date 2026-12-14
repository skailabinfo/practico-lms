export const menuLabels = {
  calendar:'Календарь', consultations:'Консультации', assistant:'AI-помощник',
  homework:'Домашние задания', tests:'Тесты', feedback:'Обратная связь', program:'Программа',
} as const;
export type MenuKey = keyof typeof menuLabels;
export const menuKeys = ['calendar','consultations','assistant','homework','tests','feedback','program'] as const;
export const menuIcons = {
  calendar:'Календарь', consultations:'Диалоги', assistant:'Звезды', homework:'Планшет',
  tests:'Список задач', feedback:'Сообщение', program:'Книга', clock:'Часы', compass:'Компас', grid:'Сетка', none:'Без иконки',
} as const;
export const menuPositions = {left:'Слева',right:'Справа',drawer:'По кнопке'} as const;
export const menuStyles = {soft:'Мягкая подсветка',line:'Акцентная линия',solid:'Заливка акцентом'} as const;
export const menuDensities = {compact:'Компактные',standard:'Стандартные',roomy:'Увеличенные'} as const;
export const homeworkPlacements = {program:'В программе',menu:'Отдельный пункт'} as const;
export const homeLayouts = {columns:'Две колонки',stacked:'Одна колонка'} as const;

export type MenuIcon = keyof typeof menuIcons;
export type MenuItem = { id:MenuKey; label:string; visible:boolean; icon:MenuIcon };
export type StudentNavigation = {
  position:keyof typeof menuPositions;
  style:keyof typeof menuStyles;
  density:keyof typeof menuDensities;
  showIcons:boolean;
  expandProgram:boolean;
  homeworkPlacement:keyof typeof homeworkPlacements;
  items:MenuItem[];
};
export const homeLabels = {
  description:'Описание курса',calendarLink:'Кнопка календаря',progress:'Мой прогресс',
  nextMeeting:'Ближайшее занятие',homework:'Блок домашних заданий',
} as const;
export type StudentHome = {layout:keyof typeof homeLayouts} & Record<keyof typeof homeLabels,boolean>;

export const defaultNavigation:StudentNavigation = {
  position:'left',style:'soft',density:'standard',showIcons:true,expandProgram:false,homeworkPlacement:'program',
  items:menuKeys.map(id=>({id,label:menuLabels[id],visible:true,icon:id})),
};
export const defaultStudentHome:StudentHome = {
  layout:'columns',description:true,calendarLink:true,progress:true,nextMeeting:true,homework:true,
};

export function menuPreviewItems(navigation:StudentNavigation) {
  const visible = navigation.items.filter(item=>item.visible);
  if (navigation.homeworkPlacement==='menu') return visible;
  const homework = visible.find(item=>item.id==='homework');
  return visible.filter(item=>item.id!=='homework').flatMap(item=>item.id==='program' && homework ? [item,homework] : [item]);
}
