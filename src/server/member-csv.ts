import { parse } from 'csv-parse/sync';
import { FieldError, readEmail } from './validation.ts';

export type MemberInput = {name:string; email:string; limit:number};
const headings = ['Имя','Email','Количество консультаций'];

export function readLimit(value: string) {
  if (!/^\d{1,6}$/.test(value || '0')) throw new FieldError('Введите целое количество консультаций от 0 до 999999.', 'consultation_limit');
  return Number(value || '0');
}

export function parseMembers(source: string): MemberInput[] {
  const delimiter = source.split(/[\r\n]/,1)[0].includes(';') ? ';' : ',';
  let rows: string[][];
  try {
    rows = parse(source,{bom:true,delimiter,skip_empty_lines:true,relax_column_count:true,trim:true});
  } catch {
    throw new FieldError('Не удалось прочитать CSV. Проверьте разделители и кавычки.');
  }
  const header = rows.shift()?.map(cell => cell.toLowerCase());
  if (!header || ![2,3].includes(header.length) || !header.every((cell,i) => cell === headings[i].toLowerCase())) {
    throw new FieldError('Первая строка должна содержать Имя, Email и необязательное Количество консультаций.');
  }
  if (!rows.length || rows.length > 1000) throw new FieldError('Загрузите от 1 до 1000 участников за один импорт.');
  const seen = new Set<string>();
  return rows.map((cells,index) => {
    try {
      if (cells.length < 2 || cells.length > header.length) throw new FieldError('Проверьте количество столбцов.');
      // Reverse the spreadsheet text prefix emitted by the exporter.
      const unpack = (cell:string) => cell.replace(/^'(?=['=@+\-\t\r\n])/,'');
      const name = unpack(cells[0]).trim();
      const email = readEmail(unpack(cells[1]));
      if (!name || name.length > 160) throw new FieldError('Имя должно содержать от 1 до 160 символов.');
      if (seen.has(email)) throw new FieldError('Этот email уже встречается в файле.');
      seen.add(email);
      return {name,email,limit:readLimit(cells[2] ?? '')};
    } catch (error) {
      if (error instanceof FieldError) throw new FieldError(`Запись ${index+1} после заголовка. ${error.message}`);
      throw error;
    }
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
