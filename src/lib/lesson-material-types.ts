import { BookOpenText, ClipboardList, ListChecks, Video } from 'lucide-react';

export const lessonMaterialTypes = {
  notes: { label:'Конспект', icon:BookOpenText, description:'Текст урока в Markdown или HTML' },
  video: { label:'Видео', icon:Video, description:'Запись занятия с YouTube' },
  quiz: { label:'Тест', icon:ListChecks, description:'Вопросы с автоматической проверкой' },
  homework: { label:'Домашнее задание', icon:ClipboardList, description:'Работа для сдачи и обратной связи' },
} as const;

export type LessonMaterialType = keyof typeof lessonMaterialTypes;
export function isLessonMaterialType(value:string|null):value is LessonMaterialType {
  return value!==null && Object.hasOwn(lessonMaterialTypes,value);
}
