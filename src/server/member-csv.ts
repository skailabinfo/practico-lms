import { parse } from 'csv-parse/sync';
import { FieldError, isUuid, readEmail } from './validation.ts';

export type MemberInput = {name:string; email:string; limit:number};
export type MemberListRow = MemberInput & {line:number};
export type DirectoryMember = {name:string; email:string; groupId?:string; limit?:number; line?:number};
const headings = ['Имя','Email','Количество консультаций'];
const maxMembers = 1000;

export function readLimit(value: string) {
  if (!/^\d{1,6}$/.test(value || '0')) throw new FieldError('Введите целое количество консультаций от 0 до 999999.', 'consultation_limit');
  return Number(value || '0');
}

function isHeader(cells: string[]) {
  return [2,3].includes(cells.length) && cells.every((cell,i) => cell.toLowerCase() === headings[i].toLowerCase());
}

function readMemberRow(cells: string[], seen: Set<string>, columns: number): MemberInput {
  if (cells.length < 2 || cells.length > columns) throw new FieldError('Укажите имя, email и при необходимости количество консультаций.');
  if (cells.some(cell => cell.includes('\0'))) throw new FieldError('В строке есть недопустимый символ.');
  // Reverse the spreadsheet text prefix emitted by the exporter.
  const unpack = (cell:string) => cell.replace(/^'(?=['=@+\-\t\r\n])/,'');
  const name = unpack(cells[0]).trim();
  if (!name || name.length > 160) throw new FieldError('Имя должно содержать от 1 до 160 символов.');
  const email = readEmail(unpack(cells[1]));
  if (seen.has(email)) throw new FieldError('Этот email указан повторно.');
  seen.add(email);
  return {name,email,limit:readLimit(cells[2] ?? '')};
}

export function parseMembers(source: string): MemberInput[] {
  const delimiter = source.split(/[\r\n]/,1)[0].includes(';') ? ';' : ',';
  let rows: string[][];
  try {
    rows = parse(source,{bom:true,delimiter,skip_empty_lines:true,relax_column_count:true,trim:true});
  } catch {
    throw new FieldError('Не удалось прочитать CSV. Проверьте разделители и кавычки.');
  }
  const header = rows.shift();
  if (!header || !isHeader(header)) {
    throw new FieldError('Первая строка должна содержать Имя, Email и необязательное Количество консультаций.');
  }
  if (!rows.length || rows.length > maxMembers) throw new FieldError('Загрузите от 1 до 1000 участников за один импорт.');
  const seen = new Set<string>();
  return rows.map((cells,index) => {
    try {
      return readMemberRow(cells,seen,header.length);
    } catch (error) {
      if (error instanceof FieldError) throw new FieldError(`Запись ${index+1} после заголовка. ${error.message}`);
      throw error;
    }
  });
}

function parseListRows<T>(source:string, header:(cells:string[])=>boolean, read:(cells:string[],seen:Set<string>)=>T): (T & {line:number})[] {
  if (Buffer.byteLength(source,'utf8') > 512000) throw new FieldError('Список больше 500 КБ. Разделите его на части.','member_list');
  const members: (T & {line:number})[] = [];
  const seen = new Set<string>();
  let first = true;
  for (const [index,line] of source.replace(/^\uFEFF/,'').split(/\r\n|[\r\n]/).entries()) {
    if (!line.trim()) continue;
    if (members.length === maxMembers) throw new FieldError('За один раз можно добавить до 1000 участников.','member_list');
    const lineNumber = index + 1;
    // Ignore separators inside quoted names. Spreadsheet tabs take priority over punctuation.
    const unquoted = line.replace(/"(?:[^"]|"")*"/g,'');
    const delimiter = ['\t',';','|',','].find(separator => unquoted.includes(separator)) ?? ',';
    let cells: string[];
    try {
      [cells] = parse(line,{delimiter,trim:true});
    } catch {
      throw new FieldError('Строка '+lineNumber+'. Проверьте кавычки и разделители.','member_list');
    }
    if (first && header(cells)) { first = false; continue; }
    first = false;
    try {
      members.push({...read(cells,seen),line:lineNumber});
    } catch (error) {
      if (error instanceof FieldError) throw new FieldError('Строка '+lineNumber+'. '+error.message,'member_list');
      throw error;
    }
  }
  if (!members.length) throw new FieldError('Введите хотя бы одну строку с именем и email.','member_list');
  return members;
}

export function parseMemberList(source:string): MemberListRow[] {
  return parseListRows(source,isHeader,(cells,seen)=>readMemberRow(cells,seen,3));
}

export function parseDirectoryList(source:string): DirectoryMember[] {
  const columns = ['имя','email','id группы','количество консультаций'];
  return parseListRows(source,
    cells => cells.length >= 2 && cells.length <= 4 && cells.every((cell,i)=>cell.toLowerCase() === columns[i]),
    (cells,seen) => {
      if (cells.length > 4) throw new FieldError('Укажите имя, email, затем при необходимости ID группы и количество консультаций.');
      const {name,email} = readMemberRow(cells.slice(0,2),seen,2);
      const groupId = cells[2]?.trim().toLowerCase();
      if (groupId && !isUuid(groupId)) throw new FieldError('Проверьте ID группы в третьем поле. Его можно скопировать в карточке группы.');
      return {name,email,groupId:groupId || undefined,limit:cells[3] ? readLimit(cells[3]) : undefined};
    });
}

export function exportMembers(members:MemberInput[]) {
  const escape = (value:string) => {
    const safe = /^\s*[=+@\-']|^[\t\r\n]/.test(value) ? "'"+value : value;
    return '"'+safe.replaceAll('"','""')+'"';
  };
  return '\uFEFF'+[headings,...members.map(member => [member.name,member.email,String(member.limit)])]
    .map(row => row.map(escape).join(',')).join('\r\n')+'\r\n';
}
