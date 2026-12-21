import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import { authRequest, json } from "./api";
import { AccountMailPreview } from "./AccountMailPreview";
import { PasswordField, passwordError } from "./PasswordField";
import { PasswordStrength } from "./PasswordStrength";
import { useHashQueryParam } from "./hashQuery";
import { Spinner } from "./components";

function AccountCard({ title, children }: { title: string; children: ReactNode }) {
  return <main className="grid min-h-screen place-items-center p-4">
    <section className="panel w-full max-w-md space-y-4 p-6">
      <h1 className="text-xl font-semibold">{title}</h1>
      {children}
      <Link className="block text-sm text-brand underline" to="/login">Повернутися до входу</Link>
    </section>
  </main>;
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState(useHashQueryParam("email") || "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [letter, setLetter] = useState<{ email: string; token: string }>();
  const [open, setOpen] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage("");
    setError("");
    setLetter(undefined);
    try {
      const result = await authRequest<{ message: string; preview_token?: string }>("/forgot-password", json("POST", { email }));
      setMessage(result.message);
      if (result.preview_token) setLetter({ email, token: result.preview_token });
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <AccountCard title="Відновлення пароля">
    <form className="space-y-3" onSubmit={submit}>
      <label className="field-label">Електронна пошта
        <input autoComplete="email" type="email" className="input" value={email}
          onChange={(event) => setEmail(event.target.value)} required />
      </label>
      <button className="btn-primary w-full justify-center" disabled={busy}>{busy && <Spinner />} Надіслати інструкцію</button>
    </form>
    {message && <p role="status" className="text-sm text-muted">{message}</p>}
    {error && <p className="error-banner" role="alert">{error}</p>}
    {letter && <section className="rounded-lg border border-emerald-300 p-4">
      <h2 className="mb-2 font-semibold">Тестова скринька</h2>
      <button type="button" className="btn-secondary" onClick={() => setOpen(true)}>Відкрити лист</button>
    </section>}
    {letter && open && <AccountMailPreview title="Лист для відновлення пароля" recipient={letter.email}
      message="Ви запросили відновлення пароля PCM. Скористайтеся посиланням протягом 15 хвилин."
      href={`/reset-password?token=${encodeURIComponent(letter.token)}`} action="Скинути пароль" onClose={() => setOpen(false)} />}
  </AccountCard>;
}

export function ResetPasswordPage() {
  const token = useHashQueryParam("token");
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !token) return;
    const problem = passwordError(password) || (password !== confirm ? "Паролі не збігаються" : "");
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError("");
    try {
      await authRequest("/reset-password", json("POST", { token, password, confirmation: confirm }));
      navigate("/login", { replace: true });
      window.setTimeout(() => toast.success("Пароль успішно змінено. Увійдіть із новим паролем"), 100);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <AccountCard title="Новий пароль">
    {token ? <form className="space-y-3" onSubmit={submit}>
      <PasswordField label="Новий пароль" value={password} onChange={setPassword} autoComplete="new-password" />
      <PasswordStrength password={password} />
      <PasswordField label="Підтвердіть новий пароль" value={confirm} onChange={setConfirm} autoComplete="new-password" />
      {error && <p className="error-banner" role="alert">{error}</p>}
      <button className="btn-primary w-full justify-center" disabled={busy}>{busy && <Spinner />} Зберегти новий пароль</button>
    </form> : <p className="error-banner" role="alert">Посилання для відновлення пароля недійсне</p>}
    <Link className="text-sm text-brand underline" to="/forgot-password">Запросити нове посилання</Link>
  </AccountCard>;
}
