import { useState, type FormEvent } from "react";
import { LogIn, Mail, Apple } from "lucide-react";
import { Spinner } from "./components";
import { PasswordField, passwordError } from "./PasswordField";
import { PasswordStrength } from "./PasswordStrength";
import { request, json } from "./api";

export function LoginForm({
  busy,
  onSubmit,
  onError,
  emailVerified,
  onResendVerification,
}: {
  busy: boolean;
  onSubmit: (email: string, password: string) => Promise<void>;
  onError: (error: string) => void;
  emailVerified?: boolean;
  onResendVerification?: () => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [oauthBusy, setOAuthBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const error = passwordError(password);
    if (error) return onError(error);
    await onSubmit(email.trim(), password);
  }
  async function startGoogle() {
    setOAuthBusy(true);
    try {
      const data = await request<{ url: string }>(
        "/auth/google/start",
        json("POST", { workspace_name: "Мій робочий простір", account_type: "FOP" }),
      );
      location.assign(data.url);
    } catch (e) {
      setOAuthBusy(false);
      onError((e as Error).message || "Не вдалося відкрити Google");
    }
  }
  async function startApple() {
    setOAuthBusy(true);
    try {
      const data = await request<{ url: string }>(
        "/auth/apple/start",
        json("POST", { workspace_name: "Мій робочий простір", account_type: "FOP" }),
      );
      location.assign(data.url);
    } catch (e) {
      setOAuthBusy(false);
      onError((e as Error).message || "Не вдалося відкрити Apple");
    }
  }
  return (
    <form onSubmit={submit} aria-label="Вхід до акаунту">
      <fieldset disabled={busy} className="space-y-4">
        <label className="field-label">
          Email
          <input
            className="input w-full"
            type="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            maxLength={320}
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              onError("");
            }}
            placeholder="you@company.com"
          />
        </label>
        <PasswordField
          label="Пароль"
          value={password}
          onChange={(value) => {
            setPassword(value);
            onError("");
          }}
          autoComplete="current-password"
        />
        {!emailVerified && onResendVerification && (
          <button
            type="button"
            className="text-sm text-brand underline"
            onClick={onResendVerification}
            disabled={busy}
          >
            Надіслати код підтвердження повторно
          </button>
        )}
        <div className="flex items-center gap-3 mt-2">
          <div className="flex-1 border-t border-slate-200 dark:border-slate-700" />
          <span className="text-xs text-muted">або увійти через</span>
          <div className="flex-1 border-t border-slate-200 dark:border-slate-700" />
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
          <button type="button" disabled={busy || oauthBusy} onClick={startGoogle} className="btn-secondary w-full justify-center py-3">
            {oauthBusy ? <Spinner size={16} /> : <Mail size={17} className="mr-2" />}Продовжити з Google
          </button>
          <button type="button" disabled={busy || oauthBusy} onClick={startApple} className="btn-secondary w-full justify-center py-3">
            {oauthBusy ? <Spinner size={16} /> : <Apple size={17} className="mr-2" />}Продовжити з Apple
          </button>
        </div>
        <button type="submit" className="btn-primary w-full justify-center">
          {busy ? <Spinner /> : <LogIn size={17} />} Увійти
        </button>
      </fieldset>
    </form>
  );
}
