import { useState, type FormEvent } from "react";
import { UserPlus, Mail, Apple } from "lucide-react";
import { Spinner } from "./components";
import { PasswordField, passwordError } from "./PasswordField";
import { PasswordStrength } from "./PasswordStrength";
import type { Registration } from "./AuthContext";
import { request, json } from "./api";

export function RegisterForm({
  busy,
  onSubmit,
  onError,
  emailVerificationRequired,
}: {
  busy: boolean;
  onSubmit: (input: Registration) => Promise<void>;
  onError: (error: string) => void;
  emailVerificationRequired?: boolean;
}) {
  const [input, setInput] = useState<Registration>({
    email: "",
    password: "",
    confirm_password: "",
    full_name: "",
    company_name: "",
    account_type: "FOP",
    workspace_name: "Мій робочий простір",
    invite_code:
      sessionStorage.getItem("pcm_active_invite_code") ||
      sessionStorage.getItem("pcm_beta_invite_code") ||
      undefined,
  });
  const [oauthBusy, setOAuthBusy] = useState(false);
  const [consent, setConsent] = useState(false);
  const [generatedHint, setGeneratedHint] = useState("");
  const passwordChecks = [
    input.password.length >= 12,
    /[A-ZА-ЯІЇЄ]/u.test(input.password),
    /[a-zа-яіїє]/u.test(input.password),
    /\d/.test(input.password),
  ];
  function field(key: keyof Registration, value: string) {
    setInput((previous) => ({ ...previous, [key]: value }));
    onError("");
  }
  function generatePassword() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
    const bytes = new Uint32Array(16);
    crypto.getRandomValues(bytes);
    const password = Array.from(bytes, (value) => alphabet[value % alphabet.length]).join("");
    setInput((previous) => ({ ...previous, password, confirm_password: password }));
    setGeneratedHint(password);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!consent) return onError("Підтвердьте згоду з правилами використання");
    if (input.full_name.trim().length < 2) return onError("Вкажіть ім’я та прізвище");
    if ((input.company_name || "").trim().length < 2) return onError("Вкажіть назву компанії");
    if (!passwordChecks.every(Boolean)) return onError("Пароль має містити 12 символів, великі/малі літери та цифру");
    const error = passwordError(input.password);
    if (error) return onError(error);
    if (input.password !== input.confirm_password)
      return onError("Паролі не збігаються");
    await onSubmit({
      ...input,
      email: input.email.trim(),
      full_name: input.full_name.trim(),
      workspace_name: input.workspace_name.trim(),
    });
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
    <form onSubmit={submit} aria-label="Реєстрація акаунту">
      <fieldset disabled={busy} className="space-y-4">
        <label className="field-label">
          Повне ім’я
          <input
            className="input w-full"
            autoComplete="name"
            required
            minLength={2}
            maxLength={120}
            value={input.full_name}
            onChange={(event) => field("full_name", event.target.value)}
            placeholder="Ім’я та прізвище"
          />
        </label>
        <label className="field-label">
          Назва компанії
          <input
            className="input w-full"
            autoComplete="organization"
            required
            minLength={2}
            maxLength={120}
            value={input.company_name || ""}
            onChange={(event) => field("company_name", event.target.value)}
            placeholder="Назва магазину або компанії"
          />
        </label>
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
            value={input.email}
            onChange={(event) => field("email", event.target.value)}
            placeholder="you@company.com"
          />
        </label>
        <div className="grid sm:grid-cols-2 gap-4">
          <PasswordField
            label="Пароль"
            value={input.password}
            onChange={(value) => field("password", value)}
            autoComplete="new-password"
          />
          <PasswordField
            label="Підтвердіть пароль"
            value={input.confirm_password}
            onChange={(value) => field("confirm_password", value)}
            autoComplete="new-password"
          />
        </div>
        <button type="button" className="btn-secondary w-full justify-center" onClick={generatePassword}>
          Згенерувати безпечний пароль
        </button>
        {generatedHint && (
          <p className="text-xs text-muted break-all">Приклад згенерованого пароля: <code>{generatedHint}</code></p>
        )}
        <div className="grid grid-cols-2 gap-2 text-xs">
          {[
            ["12+ символів", passwordChecks[0]],
            ["Велика літера", passwordChecks[1]],
            ["Мала літера", passwordChecks[2]],
            ["Цифра", passwordChecks[3]],
          ].map(([label, valid]) => (
            <span key={String(label)} className={valid ? "text-emerald-600" : "text-muted"}>
              {valid ? "✓" : "○"} {label}
            </span>
          ))}
        </div>
        <PasswordStrength password={input.password} />
        <div className="grid sm:grid-cols-2 gap-4">
          <label className="field-label">
            Тип акаунту
            <select
              className="input w-full"
              value={input.account_type}
              onChange={(event) => field("account_type", event.target.value)}
            >
              <option value="FOP">ФОП</option>
              <option value="Company">Компанія</option>
            </select>
          </label>
          <label className="field-label">
            Назва простору
            <input
              className="input w-full"
              required
              minLength={2}
              maxLength={100}
              value={input.workspace_name}
              onChange={(event) => field("workspace_name", event.target.value)}
            />
          </label>
        </div>
        {emailVerificationRequired && (
          <p className="text-xs text-muted leading-5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 p-3">
            Після реєстрації вам надішлемо лист з посиланням для підтвердження email.
          </p>
        )}
        {!emailVerificationRequired && (
          <p className="text-xs text-muted leading-5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 p-3">
            У бета-версії акаунт активується одразу. Код із пошти не потрібен.
          </p>
        )}
        <label className="flex items-start gap-3 text-xs text-muted">
          <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} className="mt-0.5" />
          Я погоджуюся з правилами використання та обробкою даних
        </label>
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
          {busy ? <Spinner /> : <UserPlus size={17} />} Створити акаунт
        </button>
      </fieldset>
    </form>
  );
}
