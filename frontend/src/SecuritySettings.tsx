import { useEffect, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import toast from "react-hot-toast";
import { json, request } from "./api";
import { Spinner } from "./components";
import { Notice } from "./notices";
import {
  getSafety,
  safetyPath,
  type Proof,
  type SafetyState,
} from "./workspaceSafety";
import type { User, Workspace } from "./types";

export function SecuritySettings({
  workspace,
  user,
}: {
  workspace: Workspace;
  user: User;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<SafetyState | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [confirmCode, setConfirmCode] = useState("");
  const [chat, setChat] = useState("");
  const [setup, setSetup] = useState<{
    secret: string;
    provisioning_uri: string;
  } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    getSafety(workspace.id, controller.signal)
      .then((next) => {
        setState(next);
        setChat(next.telegram_chat_id || "");
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause.message);
      });
    return () => controller.abort();
  }, [workspace.id, open]);
  async function act(operation: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const proof: Proof = {
    password,
    code,
    recent_login_confirmation: !!state?.recent_login_available,
  };
  if (user.is_guest || (workspace.role && !isWorkspaceOwner(workspace)))
    return null;
  return (
    <section className="panel p-5 mt-6" aria-label="Захист простору">
      <div className="flex justify-between gap-3 items-center">
        <h2 className="font-semibold flex gap-2 items-center">
          <ShieldCheck size={19} className="text-brand" /> Захист та
          підтвердження Boss
        </h2>
        <button
          className="btn-secondary text-xs"
          disabled={busy}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Згорнути захист" : "Налаштувати захист"}
        </button>
      </div>
      <p className="text-xs text-muted mt-2">
        Підозріла активність призупиняє весь простір. Підключіть автентифікатор
        і збережіть резервні коди для підтвердження.
      </p>
      {open && (
        <div className="space-y-4 mt-5">
          {error && <Notice severity="warning">{error}</Notice>}
          {!state && !error && <Spinner />}
          {state && (
            <>
              <div className="flex flex-wrap gap-3 text-xs">
                <span>
                  Автентифікатор:{" "}
                  {state.totp_enabled ? "Підключено" : "Не підключено"}
                </span>
                <span>
                  Email:{" "}
                  {state.email_configured
                    ? "Канал налаштовано"
                    : "Не налаштовано"}
                </span>
                <span>
                  Telegram:{" "}
                  {state.telegram_configured
                    ? "Бот налаштований"
                    : "Не налаштовано"}
                </span>
              </div>
              {state.totp_enabled && (
                <p className="text-xs text-muted">
                  Залишилось резервних кодів: {state.recovery_codes_remaining}.
                  Для кожної дії потрібен новий код.
                </p>
              )}
              {!state.password_confirmation_available &&
                !state.recent_login_available && (
                  <Notice severity="info">
                    Для налаштування захисту цього акаунта потрібне додаткове
                    підтвердження входу. Вийдіть і повторно увійдіть через Google
                    або email; підтвердження діє 5 хвилин.
                  </Notice>
                )}
              {state.password_confirmation_available && (
                <label className="field-label">
                  Пароль для змін захисту
                  <input
                    className="input max-w-md"
                    type="password"
                    autoComplete="current-password"
                    disabled={busy}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    maxLength={1024}
                  />
                </label>
              )}
              {state.totp_enabled && (
                <label className="field-label">
                  Поточний код автентифікатора
                  <input
                    className="input max-w-md"
                    autoComplete="one-time-code"
                    disabled={busy}
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    maxLength={6}
                  />
                </label>
              )}
              <button
                className="btn-secondary"
                disabled={busy || (!password && !state.recent_login_available)}
                onClick={() =>
                  void act(async () => {
                    setRecoveryCodes([]);
                    setSetup(
                      await request(
                        safetyPath(workspace.id, "totp/setup"),
                        json("POST", proof),
                      ),
                    );
                    setPassword("");
                    setCode("");
                  })
                }
              >
                {busy && <Spinner />}
                {state.totp_enabled
                  ? "Замінити автентифікатор"
                  : "Підключити автентифікатор"}
              </button>
              {setup && (
                <form
                  className="border border-emerald-200 dark:border-emerald-900 rounded-xl p-4 space-y-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void act(async () => {
                      const next = await request<{ recovery_codes: string[] }>(
                        safetyPath(workspace.id, "totp/confirm"),
                        json("POST", { code: confirmCode }),
                      );
                      setRecoveryCodes(next.recovery_codes);
                      setSetup(null);
                      setConfirmCode("");
                      setState(await getSafety(workspace.id));
                      toast.success(
                        "Автентифікатор підключено. Збережіть резервні коди",
                      );
                    });
                  }}
                >
                  <p className="text-xs text-muted">
                    Додайте цей ключ вручну в Google Authenticator, 1Password
                    або інший TOTP-автентифікатор. Ключ не передається стороннім
                    QR-сервісам.
                  </p>
                  <label className="field-label">
                    Ключ автентифікатора
                    <input
                      className="input font-mono"
                      readOnly
                      value={setup.secret}
                      onFocus={(event) => event.target.select()}
                    />
                  </label>
                  <label className="field-label">
                    Новий код із застосунку
                    <input
                      className="input"
                      autoComplete="one-time-code"
                      required
                      pattern="[0-9]{6}"
                      maxLength={6}
                      disabled={busy}
                      value={confirmCode}
                      onChange={(event) => setConfirmCode(event.target.value)}
                    />
                  </label>
                  <button className="btn-primary" disabled={busy}>
                    Підтвердити автентифікатор
                  </button>
                </form>
              )}
              {recoveryCodes.length > 0 && (
                <div className="rounded-xl border border-amber-300 p-4">
                  <p className="font-semibold text-sm">
                    Резервні коди — показані лише зараз
                  </p>
                  <p className="text-xs text-muted mt-1">
                    Збережіть їх у менеджері паролів. Кожен працює один раз.
                  </p>
                  <pre className="font-mono text-xs my-3 whitespace-pre-wrap">
                    {recoveryCodes.join("\n")}
                  </pre>
                  <button
                    className="btn-secondary text-xs"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(
                          recoveryCodes.join("\n"),
                        );
                        toast.success("Коди скопійовано");
                      } catch {
                        setError("Виділіть і скопіюйте коди вручну");
                      }
                    }}
                  >
                    Скопіювати резервні коди
                  </button>
                  <button
                    className="text-xs underline ml-4"
                    onClick={() => setRecoveryCodes([])}
                  >
                    Я зберіг коди
                  </button>
                </div>
              )}
              <form
                className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void act(async () => {
                    setState(
                      await request(
                        safetyPath(workspace.id, "contact"),
                        json("PUT", { ...proof, telegram_chat_id: chat }),
                      ),
                    );
                    setPassword("");
                    setCode("");
                    toast.success("Канал безпекових сповіщень збережено");
                  });
                }}
              >
                <label className="field-label">
                  Telegram chat ID Boss
                  <input
                    className="input max-w-md"
                    value={chat}
                    disabled={busy}
                    onChange={(event) => setChat(event.target.value)}
                    maxLength={21}
                    pattern="-?[0-9]{1,20}"
                    placeholder="Наприклад, 123456789"
                  />
                </label>
                <p className="text-xs text-muted">
                  Спочатку почніть розмову з корпоративним ботом. Токен бота й
                  SMTP налаштовує адміністратор сервера; повідомлення надходять
                  лише при інциденті.
                </p>
                <button
                  className="btn-secondary"
                  disabled={
                    busy || (!password && !state.recent_login_available)
                  }
                >
                  Зберегти Telegram для сповіщень
                </button>
              </form>
            </>
          )}
        </div>
      )}
    </section>
  );
}
import { isWorkspaceOwner } from "./permissions";
