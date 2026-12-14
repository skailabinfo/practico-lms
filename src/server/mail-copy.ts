import sanitizeHtml from 'sanitize-html';
import { FieldError } from './validation.ts';

export type MailFormat = 'text' | 'html';
export type Purpose = 'message' | 'invite' | 'access';
export const purposeNames = {message:'Обычное письмо', invite:'Первое приглашение', access:'Повторная отправка доступа'};
type Person = {name:string; group_name:string; title?:string; email?:string};

export const escapeMail = (text:string) => text.replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]!));
export function personalize(text:string, values:Person, escape=false) {
  const vars:Record<string,string> = {'имя':values.name,'группа':values.group_name,'курс':values.title ?? '','email':values.email ?? ''};
  return text.replace(/{{(имя|группа|курс|email)}}/g, (_,key:string) => escape ? escapeMail(vars[key]) : vars[key]);
}

export function validateCopy(subject:string, body:string, invitation:boolean, format:string='text') {
  if (format!=='text' && format!=='html') throw new FieldError('Выберите формат письма.');
  if (!subject || subject.length>160 || /[\r\n]/.test(subject)) throw new FieldError('Введите тему в одну строку до 160 символов.','subject');
  if (!body || body.length>(format==='html'?120000:12000)) throw new FieldError('Проверьте длину письма: до 12 000 символов текста или 120 000 символов HTML.','body');
  for (const [variable] of (subject+' '+body).matchAll(/{{[^}]*}}/g)) {
    if (!['{{имя}}','{{email}}','{{группа}}',...(invitation ? ['{{курс}}'] : [])].includes(variable)) throw new FieldError('Неизвестная подстановка '+variable);
  }
}

const length = /^(?:0|\d+(?:\.\d+)?(?:px|em|rem|%))(?: (?:0|\d+(?:\.\d+)?(?:px|em|rem|%))){0,3}$/i;
const color = /^(?:#[\da-f]{3,8}|[a-z]{3,18}|rgba?\([\d\s.,%]+\))$/i;
function cleanHtml(source:string) {
  return sanitizeHtml(source,{
    allowedTags:[...sanitizeHtml.defaults.allowedTags,'img','center','br','hr'],
    allowedAttributes:{'*':['style','align'],a:['href','title'],img:['src','alt','width','height'],table:['width','role','cellpadding','cellspacing','border'],td:['colspan','rowspan','width','valign'],th:['colspan','rowspan']},
    allowedSchemes:['https','mailto'],allowedSchemesByTag:{img:['https']},allowProtocolRelative:false,
    allowedStyles:{'*':{color:[color],'background-color':[color],padding:[length],margin:[length],width:[length],'max-width':[length],height:[length],
      'font-size':[length],'border-radius':[length],'font-weight':[/^(normal|bold|[1-9]00)$/], 'font-family':[/^[a-z\s,'"-]+$/i],
      'text-align':[/^(left|center|right)$/],'line-height':[/^[\d.]+(?:px|em|%)?$/], 'text-decoration':[/^(underline|none)$/],
      'border-collapse':[/^(collapse|separate)$/]}},
  });
}
function plain(html:string) {
  return sanitizeHtml(html.replace(/<br\s*\/?>|<\/(?:p|div|h[1-6]|li|tr)>/gi,'\n'),{allowedTags:[],allowedAttributes:{}}).replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g,e=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'",'&nbsp;':' '}[e]!)).trim();
}

export function renderMailBody(body:string,format:MailFormat,person:Person) {
  if (format==='html') {
    const html=cleanHtml(personalize(body,person,true));
    return {html,text:plain(html)};
  }
  const text=personalize(body,person);
  return {html:'<p>'+escapeMail(text).replaceAll('\n','<br>')+'</p>',text};
}

export interface MailContent {
  email:string; subject:string; intro:string; bodyHtml?:string; url:URL; action:string; expiry:string;
  credentials?:{login:string; temporary?:string};
}
export function renderEnvelope(message:MailContent, support?:string) {
  const {subject,intro,bodyHtml,url,action,expiry,credentials}=message;
  const login=credentials && 'Логин: '+credentials.login;
  const temporary=credentials?.temporary && 'Временный пароль: '+credentials.temporary;
  const credentialHint=temporary ? 'При первом входе задайте свой постоянный пароль.' : credentials ? 'Используйте свой пароль. Если забыли его, нажмите «Забыли пароль?» на странице входа.' : '';
  const details=[login,temporary,credentialHint].filter(Boolean).join('\n');
  const contact=support?'Поддержка: '+support:'';
  const html='<!doctype html><html lang="ru"><body style="margin:0;background:#f5f8fc;color:#1e1e1e;font:16px/1.6 Arial,sans-serif"><div style="max-width:580px;margin:24px auto;background:#fff;border:1px solid #d8e1ed;border-radius:16px;padding:28px">'+
    '<strong style="font-size:21px">Practico<span style="color:#005fcc">.ai</span></strong><h1 style="font-size:24px;line-height:1.3">'+escapeMail(subject)+'</h1>'+
    (bodyHtml ?? '<p>'+escapeMail(intro).replaceAll('\n','<br>')+'</p>')+
    (details?'<p style="background:#edf4ff;padding:14px;overflow-wrap:anywhere;word-break:break-word">'+escapeMail(details).replaceAll('\n','<br>')+'</p>':'')+
    '<p><a style="display:inline-block;background:#005fcc;color:#fff;padding:10px 18px;border-radius:9px;text-decoration:none" href="'+escapeMail(url.href)+'">'+escapeMail(action)+'</a></p>'+
    [expiry,contact].filter(Boolean).map(s=>'<p style="color:#626773;font-size:13px">'+escapeMail(s)+'</p>').join('')+'</div></body></html>';
  return {html,text:[intro,details,action+': '+url.href,expiry,contact].filter(Boolean).join('\n\n')};
}

export function exampleMail(template:{subject:string;body:string;purpose:Purpose;format:MailFormat}, person:Person, base:string, activated=false, options:{assignmentId?:string|null;support?:string}={}) {
  const invite=template.purpose==='invite' || template.purpose==='access' && !activated;
  const body=renderMailBody(template.body,template.format,person);
  const subject=personalize(template.subject,person);
  const path=!invite && template.purpose==='access' && options.assignmentId ? '/courses/'+options.assignmentId : '/login';
  return {subject,...renderEnvelope({email:person.email ?? '',subject,intro:body.text,bodyHtml:body.html,
    url:new URL(path,base),action:invite?'Активировать аккаунт':template.purpose==='access'?'Открыть курс':'Открыть кабинет',
    credentials:template.purpose==='message'?undefined:{login:person.email ?? '',temporary:invite?'Демонстрационный пароль':undefined},
    expiry:invite?'Ссылка действует 72 часа с момента создания.':''},options.support)};
}
