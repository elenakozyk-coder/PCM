import { useState, type FormEvent } from "react";
import { LogIn } from "lucide-react";
import { Spinner } from "./components";
import { PasswordField, passwordError } from "./PasswordField";

export function LoginForm({
  busy,
  onSubmit,
  onError,
}: {
  busy: boolean;
  onSubmit: (email: string, password: string) => Promise<void>;
  onError: (error: string) => void;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    const error = passwordError(password);
    if (error) return onError(error);
    await onSubmit(email.trim(), password);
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
        <button type="submit" className="btn-primary w-full justify-center">
          {busy ? <Spinner /> : <LogIn size={17} />} Увійти
        </button>
      </fieldset>
    </form>
  );
}
