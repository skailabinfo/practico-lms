export class FieldError extends Error {
  field?: string;

  constructor(message: string, field?: string) {
    super(message);
    this.field = field;
  }
}

export function field(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

export function readText(form: FormData, name: string, label: string, max = 160, required = true) {
  const value = field(form, name).trim();
  if ((required && !value) || value.length > max) {
    throw new FieldError(`${label}. Допустимая длина: ${required ? 1 : 0}-${max} символов.`, name);
  }
  return value;
}

export const normalizeEmail = (value: string) => value.trim().toLowerCase();
export function readEmail(value: string) {
  const email = normalizeEmail(value);
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new FieldError('Введите действующий email.', 'email');
  }
  return email;
}

export function isUuid(value: string | undefined): value is string {
  return Boolean(value && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value));
}

export function youtubeId(value: string) {
  if (!value) return null;
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error();
    let id: string | null = null;
    if (host === 'youtu.be') id = url.pathname.split('/')[1];
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)) {
      if (url.pathname === '/watch') id = url.searchParams.get('v');
      if (url.pathname.startsWith('/shorts/')) id = url.pathname.split('/')[2];
    }
    if (id && /^[\w-]{11}$/.test(id)) return id;
  } catch {
    // Invalid URLs share the same field feedback.
  }
  throw new FieldError('Вставьте ссылку на видео YouTube.', 'video');
}

export function readTimezone(value: string) {
  if (value === 'UTC' || /^[A-Za-z_]+(?:\/[A-Za-z_+\d-]+)+$/.test(value)) {
    try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone; }
    catch { /* The group needs a known IANA zone. */ }
  }
  throw new FieldError('Введите часовой пояс IANA, например Asia/Jerusalem.', 'timezone');
}

export function localDate(value: string, timezone: string, fieldName = 'opens_at') {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    throw new FieldError('Укажите дату и время.', fieldName);
  }
  const utc = new Date(`${value}Z`);
  if (Number.isNaN(utc.getTime()) || utc.toISOString().slice(0,16) !== value || utc.getUTCFullYear() < 2000) {
    throw new FieldError('Укажите действительную дату.', fieldName);
  }
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23',
  });
  const offsets = [-86400000, 0, 86400000].map(shift => {
    const probe = new Date(utc.getTime() + shift);
    const local = formatter.format(probe).replace(' ', 'T');
    return new Date(`${local}Z`).getTime() - probe.getTime();
  });
  const matches = [...new Set(offsets)].map(offset => new Date(utc.getTime() - offset))
    .filter(date => formatter.format(date).replace(' ', 'T') === value);
  if (matches.length !== 1) {
    throw new FieldError('В часовом поясе группы это время пропущено или повторяется. Выберите другое время.', fieldName);
  }
  return matches[0];
}
