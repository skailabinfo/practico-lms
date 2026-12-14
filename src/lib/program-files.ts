import type { LessonView } from '../server/lesson-views.ts';

export type MaterialFile = { id:string; title:string; name:string; size:number };
export type LessonResources = { titles?:Partial<Record<LessonView,string>>; files?:MaterialFile[] };
export const maxMaterialBytes = 10 * 1024 * 1024;

export function fileDetail(file:MaterialFile) {
  const unit = file.size >= 1024 * 1024 ? 'МБ' : 'КБ';
  const value = unit==='МБ' ? file.size/(1024*1024) : Math.max(1,file.size/1024);
  return file.name+' · '+value.toLocaleString('ru',{maximumFractionDigits:1})+' '+unit;
}
