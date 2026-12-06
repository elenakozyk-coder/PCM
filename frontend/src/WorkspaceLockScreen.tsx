import { useRef, useState, type FormEvent } from "react";
import { RefreshCw, ShieldAlert } from "lucide-react";
import { Spinner } from "./components";
import { Notice } from "./notices";
import { ApiError } from "./api";
import {
  resendSecurity,
  unlockWorkspace,
  type Proof,
  type RecoveryLink,
  type SafetyState,
} from "./workspaceSafety";
import type { Workspace } from "./types";

export function WorkspaceLockScreen({
  workspace,
  state,
  recovery,
  onState,
  onRefresh,
}: {
  workspace: Workspace;
  state: SafetyState;
  recovery: RecoveryLink | null;
  onState: (state: SafetyState) => void;
  onRefresh: () => Promise<unknown>;
}) {
  const [method, setMethod] = useState("code");
  const linkMatches = recovery?.workspace_id === workspace.id && recovery.incident_id === state.incident_id;
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState<{
    message: string;
    critical: boolean;
  } | null>(null);
  async function act(operation: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch (cause) {
      setError({
        message: (cause as Error).message,
        critical: cause instanceof ApiError && cause.severity === "critical",
      });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void act(async () => {
      const proof: Proof = state.totp_enabled
        ? method === "recovery"
          ? { recovery_code: code }
          : { code }
        : {
            password,
            recent_login_confirmation: !!state.recent_login_available,
          };
      const token =
        recovery?.workspace_id === workspace.id &&
        recovery.incident_id === state.incident_id
          ? recovery.token
          : undefined;
      const next = await unlockWorkspace(
        workspace.id,
        state.incident_id!,
        proof,
        token,
      );
      onState(next);
      setCode("");
      setPassword("");
    });
  }
  return (
    <section
      className="rounded-3xl bg-black text-white border border-slate-700 p-6 sm:p-10 max-w-3xl mx-auto"
      role="alert"
      data-severity="security"
      aria-label="Блокування робочого простору"
    >
      <ShieldAlert size={40} className="mb-5" />
      <p className="text-xs tracking-widest text-slate-400 uppercase">
        Безпека PCM · {workspace.name}
      </p>
      <h1 className="text-2xl font-semibold mt-3">
        Простір тимчасово заблоковано
      </h1>
      <p className="text-base mt-4">
        Suspicious activity detected. Awaiting Boss's confirmation.
      </p>
      <p className="text-sm text-slate-300 mt-3 leading-6">
        Роботу цього простору призупинено для всіх учасників. Нові операції не
        виконуються до підтвердження Boss.
      </p>
      {state.can_unlock ? (
        <>
          <form className="mt-7 space-y-4" onSubmit={submit}>
            {state.totp_enabled ? (
              <>
                <label className="field-label text-slate-200">
                  Спосіб підтвердження
                  <select
                    className="input"
                    value={method}
                    disabled={busy}
                    onChange={(event) => {
                      setMethod(event.target.value);
                      setCode("");
                    }}
                  >
                    <option value="code">Автентифікатор</option>
                    <option value="recovery">Резервний код</option>
                  </select>
                </label>
                <label className="field-label text-slate-200">
                  {method === "recovery"
                    ? "Резервний код"
                    : "Код автентифікатора"}
                  <input
                    className="input"
                    required
                    autoComplete="one-time-code"
                    value={code}
                    disabled={busy}
                    maxLength={40}
                    onChange={(event) => setCode(event.target.value)}
                  />
                </label>
                <p className="text-xs text-slate-400">
                  Використайте новий код. Пароль і посилання не обходять
                  підключений автентифікатор.
                </p>
              </>
            ) : linkMatches ? (
              <p className="text-sm text-slate-300">
                Посилання для підтвердження отримано. Підтвердьте відновлення як
                Boss.
              </p>
            ) : state.recent_login_available ? (
              <p className="text-sm text-slate-300">
                Нещодавній вхід підтверджено. Підтвердьте відновлення як Boss.
              </p>
            ) : state.password_confirmation_available ? (
              <label className="field-label text-slate-200">
                Пароль Boss
                <input
                  className="input"
                  type="password"
                  required
                  autoComplete="current-password"
                  maxLength={1024}
                  disabled={busy}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>
            ) : (
              <p className="text-sm text-slate-300">
                Скористайтеся надісланим посиланням або вийдіть і повторно увійдіть
                через Google чи email. Підтвердження входу діє 5 хвилин.
              </p>
            )}
            {error && (
              <Notice severity={error.critical ? "critical" : "warning"}>
                {error.message}
              </Notice>
            )}
            <button
              className="btn-primary"
              disabled={
                busy ||
                !state.incident_id ||
                (!state.totp_enabled &&
                  !state.password_confirmation_available &&
                  !state.recent_login_available &&
                  !linkMatches)
              }
            >
              {busy && <Spinner />} Підтвердити та розблокувати
            </button>
          </form>
          <div className="border-t border-slate-700 mt-7 pt-5 text-xs text-slate-300 space-y-2">
            {state.notifications.map((item, index) => (
              <p key={index}>
                {item.channel}:{" "}
                {(
                  {
                    pending: "Очікує доставки",
                    sending: "Надсилається",
                    sent: "Прийнято каналом доставки",
                    unconfigured: "Канал не налаштовано",
                    failed: "Доставку не підтверджено",
                    exhausted: "Спроби доставки вичерпано",
                    cancelled: "Скасовано",
                  } as Record<string, string>
                )[item.status] || item.status}
              </p>
            ))}
            {!state.email_configured && !state.telegram_configured && (
              <p>
                Сповіщення email/Telegram ще не налаштовані. Вони не
                позначаються як надіслані.
              </p>
            )}
            <button
              className="underline text-white"
              disabled={
                busy || (!state.email_configured && !state.telegram_configured)
              }
              onClick={() =>
                void act(async () =>
                  onState(await resendSecurity(workspace.id)),
                )
              }
            >
              Повторити сповіщення Boss
            </button>
          </div>
        </>
      ) : (
        <p className="mt-7 text-sm text-slate-300">
          Підтвердження доступне лише Boss. Стан оновиться автоматично після
          розблокування.
        </p>
      )}
      <button
        className="mt-6 inline-flex gap-2 items-center text-xs underline"
        disabled={busy}
        onClick={() =>
          void act(async () => {
            await onRefresh();
          })
        }
      >
        <RefreshCw size={14} /> Оновити стан
      </button>
    </section>
  );
}
