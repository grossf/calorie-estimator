// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Login } from './Login.tsx';
import { ApiClientError } from '../api/client.ts';
import { makeStubClient, offline } from '../testing/client.ts';
import { makeUser } from '../testing/fixtures.ts';

afterEach(cleanup);

function fillIn(username: string, password: string): void {
  fireEvent.change(screen.getByLabelText('Benutzername'), { target: { value: username } });
  fireEvent.change(screen.getByLabelText('Passwort'), { target: { value: password } });
}

describe('Login', () => {
  it('renders the form', () => {
    render(<Login client={makeStubClient()} onAuthenticated={vi.fn()} />);

    expect(screen.getByLabelText('Benutzername')).toBeDefined();
    expect(screen.getByLabelText('Passwort')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Anmelden' })).toBeDefined();
  });

  it('hands the user up on success', async () => {
    const user = makeUser({ username: 'felix' });
    const client = makeStubClient({ login: () => Promise.resolve({ user }) });
    const onAuthenticated = vi.fn();

    render(<Login client={client} onAuthenticated={onAuthenticated} />);
    fillIn('felix', 'hunter2');
    fireEvent.click(screen.getByRole('button', { name: 'Anmelden' }));

    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(user));
  });

  it('sends exactly what was typed', async () => {
    const login = vi.fn(() => Promise.resolve({ user: makeUser() }));
    render(<Login client={makeStubClient({ login })} onAuthenticated={vi.fn()} />);

    fillIn('felix', 'hunter2');
    fireEvent.click(screen.getByRole('button', { name: 'Anmelden' }));

    await waitFor(() => expect(login).toHaveBeenCalledWith('felix', 'hunter2'));
  });

  it('shows the server message for a wrong password and stays put', async () => {
    const client = makeStubClient({
      login: () =>
        Promise.reject(
          new ApiClientError(401, 'invalid_credentials', 'Username or password is wrong.'),
        ),
    });
    const onAuthenticated = vi.fn();

    render(<Login client={client} onAuthenticated={onAuthenticated} />);
    fillIn('felix', 'wrong');
    fireEvent.click(screen.getByRole('button', { name: 'Anmelden' }));

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Benutzername oder Passwort stimmt nicht.',
    );
    expect(onAuthenticated).not.toHaveBeenCalled();
  });

  it('distinguishes a dead server from a wrong password', async () => {
    const client = makeStubClient({ login: () => Promise.reject(offline()) });

    render(<Login client={client} onAuthenticated={vi.fn()} />);
    fillIn('felix', 'hunter2');
    fireEvent.click(screen.getByRole('button', { name: 'Anmelden' }));

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Keine Verbindung zum Server.',
    );
  });

  it('does not submit an empty form', () => {
    const login = vi.fn(() => Promise.resolve({ user: makeUser() }));
    render(<Login client={makeStubClient({ login })} onAuthenticated={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Anmelden' }));

    expect(login).not.toHaveBeenCalled();
  });

  it('cannot be submitted twice while the first attempt is in flight', async () => {
    let resolve: ((value: { user: ReturnType<typeof makeUser> }) => void) | undefined;
    const login = vi.fn(
      () => new Promise<{ user: ReturnType<typeof makeUser> }>((r) => { resolve = r; }),
    );

    render(<Login client={makeStubClient({ login })} onAuthenticated={vi.fn()} />);
    fillIn('felix', 'hunter2');

    const button = screen.getByRole('button', { name: 'Anmelden' });
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole('button')).toHaveProperty('disabled', true));
    fireEvent.click(screen.getByRole('button'));

    expect(login).toHaveBeenCalledTimes(1);
    resolve?.({ user: makeUser() });
  });

  it('speaks English when asked to', () => {
    render(<Login client={makeStubClient()} onAuthenticated={vi.fn()} locale="en" />);

    expect(screen.getByLabelText('Username')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeDefined();
  });
});
