import { showError } from "./notices";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  FileSpreadsheet,
  Globe,
  ShieldCheck,
  X,
} from "lucide-react";
import toast from "react-hot-toast";
import { ApiError, download, json, request, workspacePath } from "./api";
import { Spinner, Status } from "./components";
import { useDialog } from "./useDialog";
import { PromApiSync } from "./PromApiSync";
import { FeedsPanel } from "./FeedsPanel";
import type { User, Workspace } from "./types";
import { eventSeverity, type Severity } from "./errorLevels";
import {
  exportValidationErrors,
  validateExport,
  type ExportValidationDestination,
} from "./exportValidation";

const channels = [
  {
    id: "excel",
    title: "Excel",
    subtitle: "Стилізований файл .xlsx",
    external: false,
  },
  { id: "csv", title: "CSV", subtitle: "Таблиця UTF-8", external: false },
  {
    id: "google_sheets",
    title: "Google Sheets",
    subtitle: "Додати рядки до підключеної таблиці",
    external: true,
  },
  {
    id: "prom",
    title: "Prom.ua",
    subtitle: "Додатковий YML-імпорт через API",
    external: true,
  },
] as const;
type Destination = (typeof channels)[number]["id"];
type Result = {
  severity?: Severity;
  status: string;
  message?: string;
  import_id?: string;
  run_id?: string;
};
type Connections = {
  items: { destination: string; configured: boolean }[];
  service_account_email: string | null;
};

export function ExportDrawer({
  workspace,
  user,
  selected,
  versions,
  onClose,
}: {
  workspace: Workspace;
  user: User;
  selected: Set<string>;
  versions: Record<string, number>;
  onClose: () => void;
}) {
  // Freeze the reviewed selection for this drawer's entire lifetime.
  const [cardIds] = useState(() => [...selected]);
  const [expectedVersions, setExpectedVersions] = useState(() => ({
    ...versions,
  }));
  const [destinations, setDestinations] = useState<Destination[]>(["excel"]);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState<Partial<Record<Destination, Result>>>(
    {},
  );
  const [connections, setConnections] = useState<Connections | null>(null);
  const [connectionError, setConnectionError] = useState("");
  const panel = useRef<HTMLElement>(null);
  const scope = workspacePath(workspace.id);
  useDialog(panel, onClose, busy);
  const loadConnections = useCallback(
    async (signal?: AbortSignal) => {
      setConnectionError("");
      try {
        const data = await request<Connections>(scope + "/connections", {
          signal,
        });
        if (!signal?.aborted) setConnections(data);
      } catch (cause) {
        if (!signal?.aborted) setConnectionError((cause as Error).message);
      }
    },
    [scope],
  );
  useEffect(() => {
    if (user.is_guest) return;
    const controller = new AbortController();
    void loadConnections(controller.signal);
    return () => controller.abort();
  }, [loadConnections, user.is_guest]);
  const configured = (id: Destination) =>
    connections?.items.some(
      (item) => item.destination === id && item.configured,
    ) &&
    (id !== "google_sheets" || Boolean(connections.service_account_email));
  const runnable = destinations.filter(
    (id) => !results[id] || results[id]?.status === "error",
  );
  const setResult = (id: Destination, result: Result) =>
    setResults((previous) => ({ ...previous, [id]: result }));

  async function start() {
    if (running.current || !runnable.length || !cardIds.length) return;
    running.current = true;
    setBusy(true);
    setError("");
    const destinationsToValidate: ExportValidationDestination[] = runnable.map(
      (id) => (id === "excel" ? "xlsx" : id),
    );
    let failed = false;
    try {
      const validation = await validateExport(
        workspace.id,
        cardIds,
        destinationsToValidate,
      );
      const validationErrors = exportValidationErrors(validation);
      if (!validation.valid) {
        setError(validationErrors.join("\n"));
        return;
      }
      if (
        cardIds.some(
          (id) =>
            !Number.isSafeInteger(expectedVersions[id]) ||
            expectedVersions[id] < 1,
        )
      )
        throw new Error("Оновіть каталог перед підтвердженням товарів");
      const review = await request<{ versions: Record<string, number> }>(
        scope + "/products/review",
        json("POST", {
          card_ids: cardIds,
          versions: Object.fromEntries(
            cardIds.map((id) => [id, expectedVersions[id]]),
          ),
        }),
      );
      setExpectedVersions(review.versions);
      const body = { card_ids: cardIds };
      for (const destination of runnable) {
        setResult(destination, {
          status: "processing",
          message: "Надсилаємо…",
        });
        try {
          if (destination === "excel" || destination === "csv") {
            const format = destination === "excel" ? "xlsx" : "csv";
            await download(
              scope + "/export/" + format,
              "SKU-PRIM-Products." + format,
              body,
            );
            setResult(destination, {
              status: "success",
              message: "Файл завантажено",
            });
          } else {
            // Separate channel attempts preserve successful results after a partial failure.
            const response = await request<
              Partial<Record<Destination, Result>>
            >(
              scope + "/sync",
              json("POST", {
                ...body,
                destinations: [destination],
                request_key: crypto.randomUUID(),
              }),
            );
            const result = response[destination] ?? {
              status: "unknown",
              message: "Сервер не повернув результат каналу",
            };
            setResult(destination, result);
            failed ||= ["error", "unknown"].includes(result.status);
          }
        } catch (cause) {
          failed = true;
          // A lost HTTP response can follow a successful remote write. Never auto-retry it.
          const uncertain =
            destination !== "excel" &&
            destination !== "csv" &&
            (!(cause instanceof ApiError) ||
              cause.status === 0 ||
              cause.status >= 500 ||
              cause.status === 409);
          setResult(destination, {
            status: uncertain ? "unknown" : "error",
            message: uncertain
              ? "Результат доставки невідомий. Перевірте канал і журнал перед новим надсиланням."
              : (cause as Error).message,
          });
        }
      }
      window.dispatchEvent(new Event("catalog-updated"));
      if (failed)
        toast.error("Частину операцій не завершено. Перевірте результати", {
          id: "export-result",
        });
      else
        toast.success("Експорт виконано. Результати показано нижче", {
          id: "export-result",
        });
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  async function refreshProm(result: Result) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const next = await request<Result>(
        scope + `/sync/${result.run_id}/prom/status`,
        json("POST"),
      );
      setResult("prom", next);
      window.dispatchEvent(new Event("catalog-updated"));
    } catch (cause) {
      showError(cause);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return (
    <div
      className="overlay drawer-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <aside
        className="export-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Експорт товарів"
        aria-busy={busy}
        ref={panel}
        tabIndex={-1}
      >
        <header className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center">
          <div>
            <div className="section-kicker">НАСТУПНИЙ КРОК</div>
            <h2 className="text-xl font-semibold mt-2">Експорт товарів</h2>
          </div>
          <button
            className="icon-btn"
            disabled={busy}
            aria-label="Закрити експорт"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </header>
        <div className="p-6 flex-1 overflow-auto">
          <div className="bg-emerald-50 dark:bg-emerald-950/50 rounded-xl p-4 flex items-center gap-3 mb-6">
            <FileSpreadsheet className="text-brand" size={24} />
            <div>
              <strong className="text-sm">
                {cardIds.length} товарів вибрано
              </strong>
              <p className="text-xs text-muted mt-1">
                Картки будуть підтверджені перед експортом
              </p>
            </div>
          </div>
          <FeedsPanel workspace={workspace} user={user} disabled={busy} />
          <PromApiSync
            workspaceId={workspace.id}
            user={user}
            cardIds={cardIds}
            versions={expectedVersions}
            onVersionsReviewed={setExpectedVersions}
            busy={busy}
            sharedLock={running}
            onBusyChange={setBusy}
            onConfigured={() => {
              void loadConnections();
            }}
          />
          <h3 className="text-sm font-semibold mb-3">Куди надіслати?</h3>
          {channels.map(({ id, title, subtitle, external }) => {
            const unavailable = external && (user.is_guest || !configured(id));
            const locked =
              busy || Boolean(results[id] && results[id]?.status !== "error");
            return (
              <label
                key={id}
                className={`destination-option ${destinations.includes(id) ? "checked" : ""} ${unavailable ? "opacity-60" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={destinations.includes(id)}
                  disabled={locked || unavailable}
                  onChange={() =>
                    setDestinations((previous) =>
                      previous.includes(id)
                        ? previous.filter((item) => item !== id)
                        : [...previous, id],
                    )
                  }
                />
                <span className="destination-icon">
                  {external ? (
                    <Globe size={21} />
                  ) : (
                    <FileSpreadsheet size={21} />
                  )}
                </span>
                <span>
                  <strong className="block text-sm">{title}</strong>
                  <span className="text-xs text-muted">
                    {unavailable
                      ? user.is_guest
                        ? "Потрібен зареєстрований акаунт"
                        : connections
                          ? "Налаштуйте підключення"
                          : "Перевіряємо підключення…"
                      : subtitle}
                  </span>
                </span>
              </label>
            );
          })}
          {connectionError && (
            <p role="alert" className="error-banner text-xs mt-4">
              {connectionError}{" "}
              <button
                className="underline"
                onClick={() => {
                  void loadConnections();
                }}
              >
                Повторити перевірку
              </button>
            </p>
          )}
          {user.is_guest ? (
            <p className="text-xs text-muted leading-6 mt-4">
              Пробний простір підтримує завантаження файлів. Зареєструйтесь для
              синхронізації із зовнішніми сервісами.
            </p>
          ) : (
            <a
              href="#settings"
              className="text-xs text-brand underline"
              onClick={(event) => {
                if (busy) event.preventDefault();
                else onClose();
              }}
            >
              Налаштувати підключення
            </a>
          )}
          <div className="text-xs text-muted leading-6 mt-6 flex gap-2">
            <ShieldCheck className="text-brand shrink-0 mt-1" size={15} />
            <span>
              Перевірте дані й ціну перед відправкою. Завершені канали повторно
              не надсилаються.
            </span>
          </div>
          {error && (
            <p role="alert" className="error-banner mt-4 whitespace-pre-line">
              {error}
            </p>
          )}
          <div
            className="mt-6 space-y-3"
            aria-live="polite"
            aria-atomic="false"
          >
            {channels
              .filter((channel) => results[channel.id])
              .map(({ id, title }) => {
                const result = results[id]!;
                return (
                  <div
                    className="panel p-3"
                    key={id}
                    data-testid={`export-result-${id}`}
                  >
                    <div className="flex justify-between gap-2 items-center">
                      <strong className="text-xs">{title}</strong>
                      <Status
                        value={result.status}
                        severity={
                          result.severity || eventSeverity(result.status, id)
                        }
                      />
                    </div>
                    <p className="text-xs text-muted mt-2">
                      {result.message || "Синхронізовано"}
                      {result.import_id ? ` · ID ${result.import_id}` : ""}
                    </p>
                    {id === "prom" &&
                      result.run_id &&
                      result.status === "pending" && (
                        <button
                          className="text-xs text-brand underline mt-3"
                          disabled={busy}
                          onClick={() => refreshProm(result)}
                        >
                          Перевірити результат імпорту
                        </button>
                      )}
                    {result.status === "unknown" && (
                      <a
                        href="#logs"
                        className="text-xs text-brand underline block mt-3"
                        onClick={(event) => {
                          if (busy) event.preventDefault();
                          else onClose();
                        }}
                      >
                        Відкрити журнал операцій
                      </a>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
        <footer className="p-6 border-t border-slate-100 dark:border-slate-800">
          <button
            className="btn-primary w-full justify-center"
            disabled={busy || !runnable.length || !cardIds.length}
            onClick={start}
          >
            {busy ? <Spinner /> : <ArrowDownToLine size={17} />}{" "}
            {busy
              ? "Синхронізація…"
              : runnable.some((id) => results[id]?.status === "error")
                ? "Повторити невдалі операції"
                : !runnable.length
                  ? "Перевірте результати"
                  : "Підтвердити й почати синхронізацію"}
          </button>
          <p className="text-[11px] text-muted text-center mt-3">
            Результат кожного каналу збережеться в журналі
          </p>
        </footer>
      </aside>
    </div>
  );
}
