import { useState, type FormEvent } from "react";
import { UserPlus } from "lucide-react";
import { Spinner } from "./components";
import { PasswordField, passwordError } from "./PasswordField";
import type { Registration } from "./AuthContext";

export function RegisterForm({
  busy,
  onSubmit,
  onError,
}: {
  busy: boolean;
  onSubmit: (input: Registration) => Promise<void>;
  onError: (error: string) => void;
}) {
  const [input, setInput] = useState<Registration>({
    email: "",
    password: "",
    confirm_password: "",
    full_name: "",
    account_type: "FOP",
    workspace_name: "Мій робочий простір",
  });
  function field(key: keyof Registration, value: string) {
    setInput((previous) => ({ ...previous, [key]: value }));
    onError("");
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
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
        <p className="text-xs text-muted">
          Від 8 символів. Пробіли в паролі враховуються.
        </p>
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
        <p className="text-xs text-muted leading-5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 p-3">
          У бета-версії акаунт активується одразу. Код із пошти не потрібен.
        </p>
        <button type="submit" className="btn-primary w-full justify-center">
          {busy ? <Spinner /> : <UserPlus size={17} />} Створити акаунт
        </button>
      </fieldset>
    </form>
  );
}
