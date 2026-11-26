function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export const origin = new URL(required('APP_ORIGIN')).origin;
export const databaseUrl = required('DATABASE_URL');
export const authSecret = required('BETTER_AUTH_SECRET');
export const mailSecret = required('MAIL_PAYLOAD_SECRET');
export const supportEmail = process.env.SUPPORT_EMAIL;
const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);

if (authSecret.length < 32 || mailSecret.length < 32 || authSecret === mailSecret) {
  throw new Error('Set separate auth and mail secrets, each at least 32 characters long');
}
if (!local && (origin.startsWith('http:') || [authSecret, mailSecret].some(value => value.startsWith('local-only-')))) {
  throw new Error('Non-local origins require HTTPS and environment-specific secrets');
}
