/**
 * The login screen. There is no registration link and no "forgot password" —
 * admins create users and admins reset them (spec §0.1).
 *
 * The locale is a guess until there is a user to ask, and the guess is German
 * (`DEFAULT_LOCALE`), because that is what the users are.
 */

import { useState, type FormEvent, type JSX } from 'react';

import { errorMessage } from '../errors.ts';
import { DEFAULT_LOCALE, stringsFor } from '../strings.ts';
import type { ApiClient } from '../api/client.ts';
import type { Locale, PublicUser } from '../api/types.ts';

export interface LoginProps {
  client: ApiClient;
  onAuthenticated: (user: PublicUser) => void;
  locale?: Locale;
}

export function Login({
  client,
  onAuthenticated,
  locale = DEFAULT_LOCALE,
}: LoginProps): JSX.Element {
  const strings = stringsFor(locale);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (pending || username === '' || password === '') return;

    setPending(true);
    setError(null);
    try {
      const { user } = await client.login(username, password);
      onAuthenticated(user);
    } catch (caught) {
      setError(errorMessage(caught, locale));
      setPending(false);
    }
  }

  return (
    <main className="login">
      <form className="login__form" onSubmit={(event) => void submit(event)}>
        <h1 className="login__title">{strings.appName}</h1>

        <label className="field">
          <span className="field__label">{strings.username}</span>
          <input
            className="field__input"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </label>

        <label className="field">
          <span className="field__label">{strings.password}</span>
          <input
            className="field__input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>

        {error === null ? null : (
          <p className="notice notice--error" role="alert">
            {error}
          </p>
        )}

        <button className="button button--primary" type="submit" disabled={pending}>
          {pending ? strings.signingIn : strings.signIn}
        </button>
      </form>
    </main>
  );
}
