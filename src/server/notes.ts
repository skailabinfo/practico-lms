import sanitizeHtml from 'sanitize-html';
import { renderMarkdown } from './markdown.ts';
import { FieldError } from './validation.ts';

export type NotesFormat = 'markdown' | 'html';
export const maxNotesLength = { markdown:40000, html:160000 };

export function readNotesFormat(value: string): NotesFormat {
  if (value === 'html' || value === 'markdown') return value;
  throw new FieldError('Выберите формат конспекта.', 'notes_format');
}

export function readNotes(notes: string, format: NotesFormat) {
  if (notes.length > maxNotesLength[format]) {
    const limit = new Intl.NumberFormat('ru').format(maxNotesLength[format]);
    throw new FieldError(`Конспект должен содержать до ${limit} символов.`, 'notes');
  }
  return notes;
}

function renderHtmlDocument(source: string) {
  // Author styles are only emitted into the sandboxed document opened by HtmlNotes.
  const sanitized = sanitizeHtml(source, {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, 'style','img','details','summary','mark','samp','wbr'],
    allowedAttributes: {
      '*':['id','class','style','lang','dir','title','role','aria-*'],
      a:['href','target','rel'],
      img:['src','alt','width','height','loading'],
      td:['colspan','rowspan'], th:['colspan','rowspan','scope'],
      ol:['start','reversed'], li:['value'], details:['open'],
    },
    allowedSchemes: ['https','mailto'],
    allowedSchemesByTag: { img:['data'] },
    allowProtocolRelative: false,
    allowVulnerableTags: true,
    nonTextTags: ['script','iframe','object','embed','textarea','option','title','svg','math','template'],
    transformTags: {
      a: (tagName, attrs) => {
        const href = attrs.href?.trim() ?? '';
        delete attrs.target;
        delete attrs.rel;
        if (!/^(?:https:\/\/|mailto:|#)/iu.test(href)) delete attrs.href;
        else if (!href.startsWith('#')) Object.assign(attrs,{ target:'_blank', rel:'noopener noreferrer' });
        return { tagName, attribs:attrs };
      },
      img: (tagName, attrs) => {
        if (!/^data:image\/(?:png|jpeg|gif|webp|avif);base64,/i.test(attrs.src ?? '')) delete attrs.src;
        return { tagName, attribs:attrs };
      },
    },
  });
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="referrer" content="no-referrer">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">
    <style>
      :root { color-scheme:light; font:16px/1.6 system-ui,sans-serif; }
      *,*::before,*::after { box-sizing:border-box; }
      body { margin:0; overflow-wrap:anywhere; }
      [data-practico-notes-root] { display:flow-root; padding:4px; }
      img { max-inline-size:100%; height:auto; }
      pre,table { max-inline-size:100%; overflow:auto; }
      @media (prefers-reduced-motion:reduce) {
        *,*::before,*::after { animation:none !important; transition:none !important; }
      }
    </style>
    </head><body><div data-practico-notes-root>${sanitized}</div></body></html>`;
}

export function renderNotes(notes: string, format: NotesFormat) {
  if (!notes.trim()) return '';
  return format === 'html' ? renderHtmlDocument(notes) : renderMarkdown(notes);
}
