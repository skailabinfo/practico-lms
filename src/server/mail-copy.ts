import { FieldError } from './validation.ts';

export function personalize(text:string, values:{name:string; group_name:string; title?:string}) {
  return text.replace(/{{(имя|группа|курс)}}/g, (_,key:string) => {
    if (key === 'имя') return values.name;
    if (key === 'группа') return values.group_name;
    return values.title ?? '';
  });
}

export function validateCopy(subject:string, body:string, invitation:boolean) {
  if (!subject || subject.length>160 || /[\r\n]/.test(subject)) throw new FieldError('Введите тему в одну строку до 160 символов.','subject');
  if (!body || body.length>12000) throw new FieldError('Введите текст письма до 12 000 символов.','body');
  for (const [variable] of (subject+' '+body).matchAll(/{{[^}]*}}/g)) {
    if (!['{{имя}}','{{группа}}',...(invitation ? ['{{курс}}'] : [])].includes(variable)) throw new FieldError('Неизвестная подстановка '+variable);
  }
}
