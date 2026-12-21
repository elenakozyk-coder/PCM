import { useRef, useState, type FormEvent } from "react";
import { Modal, Spinner } from "./components";
import { oauthNames, sandboxAccounts, startSandboxOAuth, type OAuthProvider } from "./oauthService";

export function OAuthSandbox({ provider, onClose, onSession }: {
  provider: OAuthProvider; onClose: () => void; onSession: (session: unknown) => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  async function signIn(accountName: string, accountEmail: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      onSession(await startSandboxOAuth(provider, accountName, accountEmail));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void signIn(name.trim(), email.trim());
  }
  return <Modal title={`Вхід через ${oauthNames[provider]} · тестовий режим`} busy={busy} onClose={onClose}>
    <p className="mb-4 rounded-lg bg-emerald-100 p-3 text-sm text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100">
      Тестовий OAuth-провайдер для бета-перевірки. Вам буде доступний окремий демопростір.
    </p>
    <div className="mb-4 grid gap-2">
      {sandboxAccounts.map((account) => <button key={account.email} type="button" className="btn-secondary justify-start"
        disabled={busy} onClick={() => void signIn(account.name, account.email)}>
        <span className="min-w-0 text-left"><strong className="block">{account.name}</strong><span className="break-all text-xs">{account.email}</span></span>
      </button>)}
    </div>
    <form className="space-y-3" onSubmit={submit}>
      <label className="field-label">Ім’я
        <input className="input" value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={120} required />
      </label>
      <label className="field-label">Електронна пошта
        <input className="input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={320} required />
      </label>
      {error && <p className="error-banner" role="alert">{error}</p>}
      <button className="btn-primary w-full justify-center" disabled={busy}>{busy && <Spinner />} Увійти в тестовий простір</button>
    </form>
  </Modal>;
}
