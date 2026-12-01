import { DomUtils, parseDocument } from 'htmlparser2';

const hidden='[скрыто]';
const words=/[\p{L}\p{M}]+/gu;
const email=/[\p{L}\p{M}\d.!#$%&'*+/=?^_\x60{|}~-]+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/giu;
// Match complete identifiers and six-digit CSS colors before scanning their digits or letter runs.
const identifier=String.raw`#[\da-f]{6}(?![\p{L}\p{N}_])|\b(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|st_[0-9a-f]{24}|[0-9a-f]{64})\b|\b\d{4}-\d{2}-\d{2}(?:T[\d:.+-]+Z?)?`;
const identifierOrContact=new RegExp(identifier+'|'+String.raw`(?<![\p{L}\p{N}])(?:\+?\d[\s().-]*){6,14}\d(?![\p{L}\p{N}])`,'giu');
const identifierOrWord=new RegExp(identifier+'|'+words.source,'giu');
const completeIdentifier=new RegExp('^(?:'+identifier+')$','iu');
const embeddedData=/data:[^,\s"'<>]{1,100};base64,[\w+/=-]+/giu;
const canonical=(word:string)=>word.normalize('NFKC').toLowerCase().replaceAll('ё','е');

export function makePrivacyFilter(names:string[]) {
  const privateWords=new Set<string>();
  for (const name of names) for (const part of canonical(name).match(words) ?? []) {
    privateWords.add(part);
    if (!/^[а-я]{3,}$/u.test(part)) continue;
    if (/[ая]$/u.test(part)) {
      for (const ending of ['ы','и','е','у','ю','ой','ей']) privateWords.add(part.slice(0,-1)+ending);
    } else if (/[йь]$/u.test(part)) {
      for (const ending of ['я','ю','ем','е','и']) privateWords.add(part.slice(0,-1)+ending);
    } else if (/[бвгджзклмнпрстфхцчшщ]$/u.test(part)) {
      for (const ending of ['а','у','ом','ым','е']) privateWords.add(part+ending);
    }
  }
  function mask(value:string) {
    return value.replace(embeddedData,hidden).replace(email,hidden)
      .replace(identifierOrContact,(match:string,offset:number,source:string)=>{
        if (completeIdentifier.test(match)) return match;
        // A Zoom meeting number on its official join route is needed to attend the class.
        if (/https:\/\/(?:[a-z0-9-]+\.)*zoom\.(?:us|com)\/(?:j|wc\/join)\/$/iu.test(source.slice(Math.max(0,offset-120),offset))
          && /^\d{9,11}$/u.test(match)) return match;
        return hidden;
      })
      .replace(identifierOrWord,part=>!completeIdentifier.test(part) && privateWords.has(canonical(part)) ? hidden : part);
  }
  return (value:string)=>{
    const redacted=mask(value);
    let decoded=redacted;
    if (/%[\da-f]{2}/iu.test(decoded)) {
      decoded=decoded.replace(/(?:%[\da-f]{2})+/giu,part=>{try{return decodeURIComponent(part);}catch{return part;}});
    }
    if (decoded!==redacted && mask(decoded)!==decoded) return hidden;
    if (/[<&]/u.test(decoded)) {
      const doc=parseDocument(decoded);
      const privateAttribute=DomUtils.findOne(el=>Object.values(el.attribs).some(attribute=>mask(attribute)!==attribute),doc.children);
      if (privateAttribute) return hidden;
      decoded=DomUtils.textContent(doc);
    }
    // An identity can span markup, an entity, or an encoded URL. Suppress the field if that representation contains one.
    if (decoded!==redacted && mask(decoded)!==decoded) return hidden;
    return redacted;
  };
}
