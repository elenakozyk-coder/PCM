import { showError } from "./notices";
import { useEffect, useRef, useState } from "react";
import { ExternalLink, KeyRound, ShieldCheck } from "lucide-react";
import toast from "react-hot-toast";
import { Spinner, Status } from "./components";
import {
  getPromConnection,
  savePromToken,
  testPromConnection,
  type PromConnection,
} from "./promApi";
import type { User } from "./types";

export function PromTokenSettings({
  workspaceId,
  user,
  compact = false,
  busy = false,
  sharedLock,
  onBusyChange,
  onConnectionChange,
  onSaved,
}: {
  workspaceId: string;
  user: User;
  compact?: boolean;
  busy?: boolean;
  sharedLock?: { current: boolean };
  onBusyChange?: (busy: boolean) => void;
  onConnectionChange?: (connection: PromConnection | null) => void;
  onSaved?: () => void;
}) {
  const [connection, setConnection] = useState<PromConnection | null>(null);
  const [token, setToken] = useState("");
  const [action, setAction] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const localLock = useRef(false);
  const lock = sharedLock ?? localLock;
  const changed = useRef(onConnectionChange);
  changed.current = onConnectionChange;
  useEffect(() => {
    if (user.is_guest) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    getPromConnection(workspaceId, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) {
          setConnection(value);
          changed.current?.(value);
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          setConnection(null);
          changed.current?.(null);
          setError((cause as Error).message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [workspaceId, user.is_guest, reload]);
  async function run(kind: "save" | "test") {
    if (
      lock.current ||
      user.is_guest ||
      !connection ||
      (kind === "save" && (!connection.can_manage || !token.trim()))
    )
      return;
    lock.current = true;
    setAction(kind);
    onBusyChange?.(true);
    setError("");
    try {
      if (kind === "save") {
        await savePromToken(workspaceId, token);
        setToken("");
        const next = { ...connection, configured: true };
        setConnection(next);
        changed.current?.(next);
        onSaved?.();
        toast.success("Токен Prom.ua збережено");
      } else {
        const result = await testPromConnection(workspaceId);
        toast.success(result.message);
      }
    } catch (cause) {
      setError((cause as Error).message);
      showError(cause);
    } finally {
      lock.current = false;
      setAction("");
      onBusyChange?.(false);
    }
  }
  const disabled = busy || Boolean(action) || loading || user.is_guest;
  return (
    <section
      className={compact ? "space-y-3" : "panel p-6 space-y-4"}
      aria-label="Підключення Prom.ua API"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-sm flex gap-2 items-center">
          <KeyRound size={17} className="text-brand" /> Prom.ua API
        </h3>
        <Status value={connection?.configured ? "success" : "draft"} />
      </div>
      {user.is_guest ? (
        <p className="text-xs text-muted">
          Для збереження токена та зовнішньої синхронізації потрібен
          зареєстрований акаунт.
        </p>
      ) : (
        <>
          {loading && (
            <p
              role="status"
              className="text-xs text-muted flex gap-2 items-center"
            >
              <Spinner /> Перевіряємо підключення…
            </p>
          )}
          {connection && (
            <>
              <label className="field-label">
                API-токен Prom.ua
                <input
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  maxLength={1000}
                  value={token}
                  disabled={disabled || !connection.can_manage}
                  onChange={(event) => setToken(event.target.value)}
                  placeholder={
                    connection.configured
                      ? "Токен збережено · введіть новий для заміни"
                      : "Вставте токен із кабінету Prom"
                  }
                />
              </label>
              <div className="flex flex-wrap gap-2">
                {connection.can_manage && (
                  <button
                    type="button"
                    className="btn-secondary text-xs"
                    disabled={disabled || !token.trim()}
                    onClick={() => {
                      void run("save");
                    }}
                  >
                    {action === "save" && <Spinner />} Зберегти токен
                  </button>
                )}
                <button
                  type="button"
                  className="btn-secondary text-xs"
                  disabled={disabled || !connection.configured}
                  onClick={() => {
                    void run("test");
                  }}
                >
                  {action === "test" && <Spinner />} Перевірити підключення
                </button>
              </div>
              {!connection.can_manage && (
                <p className="text-xs text-muted">
                  Замінити токен може власник простору.
                </p>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="error-banner text-xs">
              {error}
            </p>
          )}
          {!connection && !loading && (
            <button
              type="button"
              className="text-xs text-brand underline"
              onClick={() => setReload((value) => value + 1)}
            >
              Повторити перевірку Prom
            </button>
          )}
        </>
      )}
      <p className="text-[11px] text-muted leading-5 flex gap-2">
        <ShieldCheck size={14} className="shrink-0 mt-0.5" /> Токен зберігається
        зашифровано на сервері та не повертається у браузер.
      </p>
      {!compact && (
        <>
          <p className="text-xs text-muted leading-6">
            Пряма JSON-синхронізація оновлює назву, опис і ціну існуючих
            товарів. Артикул використовується для зіставлення; фото та створення
            нових товарів не підтримуються цим методом публічного API.
          </p>
          <a
            className="text-xs text-brand flex gap-1 items-center"
            href="https://public-api.docs.prom.ua/"
            target="_blank"
            rel="noreferrer"
          >
            Документація Prom <ExternalLink size={12} />
          </a>
        </>
      )}
    </section>
  );
}
