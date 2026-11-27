import type { ReactNode } from 'react';
import PasswordInput from './password-input';

interface SignInPageProps {
  title: string;
  description?: string;
  children: ReactNode;
}

export function SignInPage({ title, description, children }: SignInPageProps) {
  return (
    <div className="access-page">
      <section className="access-column" aria-labelledby="access-title">
        <a className="access-brand" href="/login">
          <img src="/brand/practico-logo.png" alt="Practico" width="477" height="131" />
        </a>
        <div className="access-content">
          <header className="access-intro">
            <h1 id="access-title">{title}</h1>
            {description && <p>{description}</p>}
          </header>
          {children}
        </div>
      </section>
      <div className="access-art" aria-hidden="true" />
    </div>
  );
}

export function SignInPassword({ invalid }: { invalid: boolean }) {
  return (
    <div className="field">
      <label htmlFor="password">Пароль</label>
      <PasswordInput id="password" name="password" autoComplete="current-password" maxLength={128}
        placeholder="Введите пароль" required aria-invalid={invalid || undefined}
        aria-describedby={invalid ? 'form-error' : undefined} />
    </div>
  );
}
