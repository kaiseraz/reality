import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, type Account } from './api.ts';
import { Icon } from './ui/Icon.tsx';
import { relativeTime } from './ui/status.ts';

/** A password nobody has to think up: 16 characters from a set without look-alikes. */
export function newPassword(): string {
  const set = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  // 256 is not a multiple of the set's size; dropping the top values keeps every character as likely.
  const limit = 256 - (256 % set.length);
  let out = '';
  while (out.length < 16) {
    for (const b of bytes) if (b < limit && out.length < 16) out += set[b % set.length];
    crypto.getRandomValues(bytes);
  }
  return out;
}

/**
 * Admins add accounts here and give a new password to someone who forgot theirs (Reality sends
 * no mail); each person sees only their own tasks.
 */
export function TeamPage() {
  const [users, setUsers] = useState<Account[] | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  /** The password just set for an account, shown once beside it. */
  const [issued, setIssued] = useState<{ id: string; password: string } | null>(null);

  const load = useCallback(() => {
    api
      .users()
      .then(setUsers)
      .catch((e: unknown) =>
        setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) }),
      );
  }, []);
  useEffect(load, [load]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await api.addUser(email, password, role);
      setMessage({ ok: true, text: `Account for ${email} created. Share the password safely.` });
      setEmail('');
      setPassword('');
      load();
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const reset = async (u: Account) => {
    if (
      !window.confirm(
        `Give ${u.email} a new password? Their current one stops working and they are signed out everywhere.`,
      )
    )
      return;
    setMessage(null);
    setIssued(null);
    const password = newPassword();
    try {
      await api.setUserPassword(u.id, password);
      setIssued({ id: u.id, password });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <div className="grow">
          <h1>Accounts</h1>
          <p>Accounts on this Reality server. Tasks and data are private to each account.</p>
        </div>
      </header>
      <form className="card team-form" onSubmit={(e) => void add(e)}>
        <strong>Add an account</strong>
        <div className="row">
          <input
            type="email"
            required
            placeholder="E-mail"
            aria-label="E-mail"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <input
            type="password"
            required
            minLength={10}
            autoComplete="new-password"
            placeholder="Initial password (10+ characters)"
            aria-label="Initial password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <select
            aria-label="Role"
            value={role}
            onChange={(e) => setRole(e.target.value === 'admin' ? 'admin' : 'member')}
          >
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
          <button type="submit" className="btn-primary" disabled={busy}>
            <Icon name="plus" /> Add
          </button>
        </div>
        {message && (
          <p className={`callout ${message.ok ? 'tone-info' : 'tone-bad'}`} role="status">
            <Icon name={message.ok ? 'check' : 'alert'} /> <span>{message.text}</span>
          </p>
        )}
      </form>
      <div className="card" style={{ marginTop: 12, padding: 0 }}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>E-mail</th>
                <th>Role</th>
                <th>Created</th>
                <th>Password</th>
              </tr>
            </thead>
            <tbody>
              {(users ?? []).map((u) => (
                <tr key={u.id}>
                  <td>{u.email}</td>
                  <td>
                    <span className={`badge ${u.role === 'admin' ? 'state-enabled' : ''}`}>
                      {u.role}
                    </span>
                  </td>
                  <td>{relativeTime(u.createdAt)}</td>
                  <td>
                    {issued?.id === u.id ? (
                      <span className="issued-password">
                        New password: <code>{issued.password}</code>{' '}
                        <button
                          type="button"
                          className="btn-ghost"
                          onClick={() => void navigator.clipboard?.writeText(issued.password)}
                        >
                          <Icon name="check" /> Copy
                        </button>
                        <small className="muted">Shown once. Give it to them safely.</small>
                      </span>
                    ) : (
                      <button type="button" className="btn-ghost" onClick={() => void reset(u)}>
                        <Icon name="lock" /> Set a new password
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
