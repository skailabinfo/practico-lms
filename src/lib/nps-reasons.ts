export const npsReasons = {
  clarity:'Объяснения преподавателя', practice:'Практика и примеры', pace:'Темп занятия',
  difficulty:'Сложность', materials:'Учебные материалы', organization:'Организация занятия',
} as const;

export type NpsReason=keyof typeof npsReasons;

export function isNpsReason(value:string):value is NpsReason {
  return Object.hasOwn(npsReasons,value);
}
