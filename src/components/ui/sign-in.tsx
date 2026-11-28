import type { ReactNode } from 'react';
import PasswordInput from './password-input';

interface SignInPageProps {
  title: string;
  description?: string;
  children: ReactNode;
  name: string;
  logo: string;
  defaultLogo: boolean;
  showArt: boolean;
}

export function SignInPage({ title, description, children, name, logo, defaultLogo, showArt }: SignInPageProps) {
  return (
    <div className={showArt ? 'access-page' : 'access-page access-page-simple'}>
      <section className="access-column" aria-labelledby="access-title">
        <a className="access-brand" href="/login">
          <img className="brand-image" src={logo} alt={name} width="477" height="131" data-default-brand={defaultLogo ? 'true' : undefined} />
        </a>
        <div className="access-content">
          <header className="access-intro">
            <h1 id="access-title">{title}</h1>
            {description && <p>{description}</p>}
          </header>
          {children}
        </div>
      </section>
      {showArt && <div className="access-art" aria-hidden="true" />}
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
