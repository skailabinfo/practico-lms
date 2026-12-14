import { parse } from 'csv-parse/sync';
import { meetingJoinLink } from './meeting-link.ts';
import { FieldError, localDate } from './validation.ts';

export const maxMeetingCsvBytes=512000;
export type ImportedMeeting={line:number;title:string;start:Date;end:Date;url:string|null};
const columns:Record<string,string>={
  'название занятия':'title','название':'title','дата':'date','время':'start','начало':'start',
  'ссылка':'url','ссылка для подключения':'url','окончание':'end',
};

export function meetingCsvTemplate(day:string) {
  return '\uFEFFНазвание занятия;Дата;Время;Ссылка;Окончание\r\nВводный воркшоп;'+day+';10:00;https://meet.google.com/abc-defg-hij;11:30\r\n';
}

export function parseMeetingCsv(source:string,zone:string):ImportedMeeting[] {
  if (Buffer.byteLength(source,'utf8')>maxMeetingCsvBytes) throw new FieldError('Выберите CSV-файл до 500 КБ.');
  const text=source.replace(/^\uFEFF/,'');
  const first=text.split(/\r\n|[\r\n]/).find(line=>line.trim()) ?? '';
  const delimiter=[';','\t',','].find(value=>first.includes(value)) ?? ';';
  const lines:number[]=[];
  let entries:string[][];
  try {
    entries=parse(text,{delimiter,trim:true,skip_empty_lines:true,relax_column_count:true,
      on_record(row,info) { lines.push(info.lines); return row; }});
  } catch (error) {
    const line=(error as {lines?:number}).lines;
    throw new FieldError((line?'Строка '+line+'. ':'')+'Проверьте кавычки и разделители CSV.');
  }
  const names=(entries.shift() ?? []).map(cell=>{
    const name=cell.trim().toLowerCase();
    return Object.hasOwn(columns,name) ? columns[name] : '';
  });
  if (!['title','date','start','url'].every(key=>names.includes(key)) || names.some(key=>!key) || new Set(names).size!==names.length) {
    throw new FieldError('В первой строке укажите столбцы «Название занятия», «Дата», «Время», «Ссылка». Можно добавить «Окончание».');
  }
  if (!entries.length || entries.length>1000) throw new FieldError('Загрузите от 1 до 1000 занятий за один раз.');
  return entries.map((record,index)=>{
    const line=lines[index+1];
    try {
      if (record.length<names.length-1 || record.length>names.length || record.some(value=>value.includes('\0')))
        throw new FieldError('Проверьте количество столбцов и разделители.');
      const cells=Object.fromEntries(names.map((name,index)=>[name,record[index]?.trim() ?? '']));
      if (!cells.title || cells.title.length>160) throw new FieldError('Введите название занятия до 160 символов.');
      const date=cells.date.replace(/^(\d{2})\.(\d{2})\.(\d{4})$/,'$3-$2-$1');
      const time=(value:string)=>value.replace(/^(\d):/,'0$1:');
      const start=localDate(date+'T'+time(cells.start),'starts_at',zone)!;
      const end=cells.end ? localDate(date+'T'+time(cells.end),'ends_at',zone)! : new Date(+start+3600000);
      if (end<=start) throw new FieldError('Окончание должно быть позже начала.');
      return {line,title:cells.title,start,end,url:meetingJoinLink(cells.url)};
    } catch (error) {
      if (error instanceof FieldError) throw new FieldError('Строка '+line+'. '+error.message);
      throw error;
    }
  });
}

export function markMeetingDuplicates(rows:ImportedMeeting[],existing:{title:string;start:Date;end:Date;url:string|null}[]) {
  const key=(item:{title:string;start:Date})=>JSON.stringify([item.title,+item.start]);
  const known=new Map(existing.map(item=>[key(item),item]));
  return rows.map(item=>{
    const previous=known.get(key(item));
    if (previous && (+previous.end!==+item.end || previous.url!==item.url)) {
      throw new FieldError('Строка '+item.line+'. Занятие с таким названием и началом уже есть с другим окончанием или ссылкой. Проверьте расписание и файл.');
    }
    known.set(key(item),item);
    return {...item,duplicate:Boolean(previous)};
  });
}
