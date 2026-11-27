import { Parser } from 'htmlparser2';
import { renderNotes, type NotesFormat } from './notes.ts';

const omitted=new Set(['head','script','style','iframe','template','svg','math','object','textarea']);
const blocks=new Set(['h1','h2','h3','h4','h5','h6','p','div','section','article','aside','tr','li','ul','ol','pre','br','summary','details']);

export function studyText(notes:string, format:NotesFormat) {
  if (format==='markdown') return notes.trim();
  const parts:string[]=[];
  let hidden=0;
  const parser=new Parser({
    onopentag(tag,attributes) {
      if (hidden || omitted.has(tag)) { hidden++; return; }
      if (blocks.has(tag)) parts.push('\n');
      if (tag==='img' && attributes.alt) parts.push(attributes.alt);
    },
    ontext(text) { if (!hidden) parts.push(text); },
    onclosetag(tag) {
      if (hidden) { hidden--; return; }
      if (blocks.has(tag)) parts.push('\n');
      if (tag==='td' || tag==='th') parts.push(' | ');
    },
  });
  parser.end(renderNotes(notes,format));
  return parts.join('').replace(/[\t ]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}

// Put a matching passage in the search result even when it occurs late in a long handout.
export function studyExcerpt(text:string, query:string) {
  const words=query.toLocaleLowerCase('ru').match(/[\p{L}\p{N}]+/gu) ?? [];
  const lower=text.toLocaleLowerCase('ru');
  let index=lower.indexOf(query.toLocaleLowerCase('ru'));
  if (index<0) {
    for (const word of words.sort((a,b)=>b.length-a.length)) {
      index=lower.indexOf(word.length>=5 ? word.slice(0,-2) : word);
      if (index>=0) break;
    }
  }
  const start=Math.max(0,index-95);
  return (start?'…':'')+text.slice(start,start+420).trim()+(start+420<text.length?'…':'');
}
