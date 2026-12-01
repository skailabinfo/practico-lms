import { FieldError } from './validation.ts';

const zoomHost=(hostname:string)=>['zoom.us','zoom.com'].some(host=>hostname===host || hostname.endsWith('.'+host));

export function meetingLinkLabel(value:string) {
  return zoomHost(new URL(value).hostname) ? 'Открыть Zoom' : 'Подключиться к занятию';
}

export function zoomJoinLink(value: string, fieldName = 'zoom_url') {
  if (!value) return null;
  try {
    const url = new URL(value);
    const supportedHost = zoomHost(url.hostname);
    const joinPath = /^\/(?:j|w)\/\d{9,12}\/?$|^\/my\/[\w.-]+\/?$|^\/wc\/join\/\d{9,12}\/?$/;
    if (url.protocol === 'https:' && supportedHost && !url.username && !url.password && !url.port && joinPath.test(url.pathname)) {
      return url.href;
    }
  } catch { /* The same field feedback covers malformed and unsupported links. */ }
  throw new FieldError('Вставьте ссылку для участника из приглашения Zoom.', fieldName);
}

export function meetingJoinLink(value:string) {
  if (!value) return null;
  const url=URL.parse(value);
  if (!url || url.protocol!=='https:' || !url.hostname.includes('.') || url.username || url.password || url.href.length>1000) {
    throw new FieldError('Введите HTTPS-ссылку для подключения к занятию.','zoom_url');
  }
  if (/(^|\.)zoom\.(us|com)(\.|$)/i.test(url.hostname)) return zoomJoinLink(value);
  return url.href;
}
