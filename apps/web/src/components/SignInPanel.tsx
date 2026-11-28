import { useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '../demoAccounts';
import { sessionStore, useSession } from '../session';

/** The sign-in form beside the demo accounts. `secondary` where another action leads the screen. */
export function SignInPanel({ secondary }: { secondary?: boolean }) {
  const { expired } = useSession();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<{ message: string; credentials: boolean }>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const submitButton = useRef<HTMLButtonElement>(null);

  async function signIn(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    if (!username.trim() || !password) {
      setError({ message: 'Enter a username and a password.', credentials: true });
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      sessionStore.signIn(await api.login(username.trim(), password));
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : undefined;
      setError(
        status === 401
          ? { message: 'Wrong username or password.', credentials: true }
          : { message: `Couldn't sign in. ${cause instanceof Error ? cause.message : ''}`.trim(), credentials: false },
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function fillAccount(name: string) {
    setUsername(name);
    setPassword(DEMO_PASSWORD);
    setError(undefined);
    submitButton.current?.focus();
  }

  const invalid = error?.credentials ? true : undefined;
  const describedBy = error?.credentials ? 'login-error' : undefined;

  return (
    <>
      {expired && (
        <p className="notice" role="status">
          Your session ended. Sign in again.
        </p>
      )}
      <div className="split">
        <form className="card" onSubmit={signIn} noValidate>
          <label htmlFor="username">Username</label>
          <input
            id="username"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            readOnly={busy}
            aria-invalid={invalid}
            aria-describedby={describedBy}
          />
          <label htmlFor="password">Password</label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            enterKeyHint="go"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            readOnly={busy}
            aria-invalid={invalid}
            aria-describedby={describedBy}
          />
          {error && (
            <p id="login-error" className="form-error" role="alert">
              {error.message}
            </p>
          )}
          <button ref={submitButton} type="submit" className={secondary ? 'button' : 'button button-primary'} aria-busy={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        <section aria-labelledby="demo-heading">
          <h2 id="demo-heading">Demo accounts</h2>
          <p>
            Sample accounts for trying the app. Password for all of them: <code>{DEMO_PASSWORD}</code>
          </p>
          <ul className="card account-list">
            {DEMO_ACCOUNTS.map((account) => (
              <li key={account.username}>
                <button type="button" className="account" onClick={() => fillAccount(account.username)}>
                  <code>{account.username}</code>
                  <span>{account.label}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="hint">Choosing an account fills in the form.</p>
        </section>
      </div>
    </>
  );
}
