import { useEffect, useState, type FormEvent } from "react";
import { LogIn } from "lucide-react";
import { Link } from "react-router-dom";
import { Spinner } from "./components";
import { PasswordField, passwordError } from "./PasswordField";
import { PasswordStrength } from "./PasswordStrength";
import { OAuthButtons } from "./OAuthButtons";
import type { OAuthProvider } from "./oauthService";
import { formatRemaining, remainingLockSeconds } from "./loginSecurity";
import { PCM_STORAGE_KEYS } from "./storageKeys";

export function LoginForm({
  busy,
  oauthBusy = false,
  onSubmit,
  onError,
  onOAuth,
  emailVerified,
  onResendVerification,
}: {
  busy: boolean;
  oauthBusy?: boolean;
  onSubmit: (email: string, password: string) => Promise<void>;
  onError: (error: string) => void;
  onOAuth: (provider: OAuthProvider) => void;
  emailVerified?: boolean;
  onResendVerification?: () => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [, setTick] = useState(0);
  const remaining = remainingLockSeconds(email);
  useEffect(() => {
    const refresh = () => setTick((value) => value + 1);
    const storage = (event: StorageEvent) => {
      if (!event.key || event.key === PCM_STORAGE_KEYS.LOGIN_THROTTLE) refresh();
    };
    window.addEventListener("storage", storage);
    const interval = remaining > 0 ? window.setInterval(refresh, 1000) : undefined;
    return () => {
      window.removeEventListener("storage", storage);
      window.clearInterval(interval);
    };
  }, [remaining > 0]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || remainingLockSeconds(email)) return;
    const error = passwordError(password);
    if (error) return onError(error);
    await onSubmit(email.trim(), password);
    setTick((value) => value + 1);
  }
  return (
    <form onSubmit={submit} aria-label="Вхід до акаунту">
      <fieldset disabled={busy} className="space-y-4">
        <label className="field-label">
          Електронна пошта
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
        <Link to="/forgot-password" className="inline-block text-sm text-brand underline">Забули пароль?</Link>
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
        <OAuthButtons busy={busy || oauthBusy} onOAuth={onOAuth} />
        {remaining > 0 && <p role="status" className="error-banner tabular-nums">
          Забагато невдалих спроб входу. Повторна спроба буде доступна через {formatRemaining(remaining)}
        </p>}
        <button type="submit" className="btn-primary w-full justify-center" disabled={remaining > 0}>
          {busy ? <Spinner /> : <LogIn size={17} />} Увійти
        </button>
      </fieldset>
    </form>
  );
}
