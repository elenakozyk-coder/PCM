import { useEffect, useRef, useState } from "react";
import { Download, RefreshCw, Square } from "lucide-react";
import toast from "react-hot-toast";
import { ApiError } from "./api";
import { Modal, Spinner } from "./components";
import { Notice } from "./notices";
import {
  controlPromImport,
  importActive,
  listPromImports,
  startPromImport,
  type PromImport as Job,
} from "./omnichannelApi";
import type { User, Workspace } from "./types";

export function PromImport({
  workspace,
  user,
  disabled,
  onChanged,
}: {
  workspace: Workspace;
  user: User;
  disabled: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const requestKey = useRef("");
  const mutation = useRef(false);
  const reads = useRef(0);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const created = useRef(0);
  const storageKey = `prom-import:${user.id}:${workspace.id}`;
  function savedKey() {
    try {
      return localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  }
  function remember(key: string | null) {
    try {
      if (key) localStorage.setItem(storageKey, key);
      else localStorage.removeItem(storageKey);
    } catch {
      /* Server history still restores accepted imports. */
    }
  }
  function accept(next: Job | null) {
    setJob(next);
    if (next && next.created !== created.current) {
      created.current = next.created;
      changed.current();
    }
  }
  async function load(signal?: AbortSignal) {
    const sequence = ++reads.current;
    const data = await listPromImports(workspace.id, signal);
    const saved = savedKey();
    const next =
      data.items.find((item) => item.request_key === saved) ||
      data.items.find((item) => importActive(item)) ||
      data.items[0] ||
      null;
    if (signal?.aborted || sequence !== reads.current) return;
    accept(next);
    setLoaded(true);
    setError("");
    if (saved && data.items.some((item) => item.request_key === saved)) {
      remember(null);
      setUncertain(false);
      requestKey.current = "";
    } else if (saved) {
      requestKey.current = saved;
      setUncertain(true);
    }
  }
  useEffect(() => {
    if (!open || user.is_guest) return;
    const controller = new AbortController();
    let timer = 0;
    const poll = async () => {
      try {
        await load(controller.signal);
      } catch (cause) {
        if (!controller.signal.aborted) setError((cause as Error).message);
      }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 2500);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [open, workspace.id, user.is_guest]);
  async function start() {
    if (mutation.current) return;
    mutation.current = true;
    reads.current++;
    setBusy(true);
    setError("");
    try {
      const key = requestKey.current || crypto.randomUUID();
      requestKey.current = key;
      remember(key);
      const next = await startPromImport(workspace.id, key);
      accept(next);
      remember(null);
      requestKey.current = "";
      setUncertain(false);
      toast.success(
        "Імпорт Prom прийнято. Можна закрити вікно — обробка продовжиться",
      );
    } catch (cause) {
      setError((cause as Error).message);
      if (cause instanceof ApiError && cause.status > 0 && cause.status < 500) {
        remember(null);
        requestKey.current = "";
        setUncertain(false);
      } else setUncertain(true);
    } finally {
      setBusy(false);
      mutation.current = false;
    }
  }
  async function control(action: "cancel" | "resume") {
    if (!job || mutation.current) return;
    mutation.current = true;
    reads.current++;
    setBusy(true);
    setError("");
    try {
      accept(await controlPromImport(workspace.id, job.id, action));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
      mutation.current = false;
    }
  }
  return (
    <>
      <button
        className="btn-secondary"
        disabled={disabled || user.is_guest}
        onClick={() => {
          setOpen(true);
          setLoaded(false);
        }}
      >
        <Download size={16} /> Імпорт із Prom.ua
      </button>
      {open && (
        <Modal
          title="Імпорт каталогу з Prom.ua"
          onClose={() => setOpen(false)}
          busy={busy}
          wide
        >
          <p className="text-sm text-muted leading-6 mb-5">
            Отримаємо товари магазину через збережений API-токен. Додаємо нові
            картки як чернетки; наявні SKU та товари в кошику залишаються без
            змін. Імпорт враховує ліміт вашого тарифу.
          </p>
          {error && (
            <Notice severity="warning" className="mb-4">
              {error}
              <button
                type="button"
                className="underline ml-2"
                onClick={() =>
                  void load().catch((cause) => setError(cause.message))
                }
              >
                Перевірити стан
              </button>
            </Notice>
          )}
          {!loaded && !error && (
            <div className="flex gap-2 py-5 text-muted">
              <Spinner /> Відновлюємо стан імпорту…
            </div>
          )}
          {job && (
            <div className="panel p-5 mb-5 space-y-4">
              <div className="flex justify-between gap-3">
                <strong className="text-sm">
                  {
                    {
                      queued: "У черзі",
                      fetching: "Отримуємо каталог",
                      waiting: "Чекаємо дозволу Prom",
                      completed: "Імпорт завершено",
                      failed: "Потрібна увага",
                      cancelled: "Імпорт зупинено",
                    }[job.status]
                  }
                </strong>
                {importActive(job) && <Spinner />}
              </div>
              <p className="text-xs text-muted" role="status">
                {job.message || "Готуємо першу сторінку каталогу…"}
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  ["Прочитано", job.scanned],
                  ["Додано", job.created],
                  ["Пропущено", job.skipped],
                  ["Помилки", job.errors],
                ].map(([label, count]) => (
                  <div
                    className="rounded-xl bg-slate-50 dark:bg-slate-900 p-3"
                    key={label}
                  >
                    <span className="text-xs text-muted">{label}</span>
                    <p className="text-xl font-semibold mt-2">{count}</p>
                  </div>
                ))}
              </div>
              {job.status === "waiting" && (
                <p className="text-xs text-muted">
                  Наступна спроба:{" "}
                  {new Date(job.next_attempt).toLocaleTimeString("uk-UA")}
                </p>
              )}
              {importActive(job) ? (
                <button
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => void control("cancel")}
                >
                  <Square size={14} /> Зупинити імпорт
                </button>
              ) : (
                ["failed", "cancelled"].includes(job.status) && (
                  <button
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => void control("resume")}
                  >
                    <RefreshCw size={14} /> Продовжити з останньої сторінки
                  </button>
                )
              )}
            </div>
          )}
          <Notice severity="info" className="mb-5">
            Деталі й помилки кожного обробленого товару доступні в журналі
            операцій. Після імпорту перевірте назви, наявність, категорії та
            підтвердьте картки перед експортом.
          </Notice>
          <div className="flex flex-wrap gap-3 justify-between items-center">
            <a
              href="#settings"
              className="text-sm text-brand underline"
              onClick={() => setOpen(false)}
            >
              Налаштування токена Prom
            </a>
            <button
              className="btn-primary"
              disabled={busy || !loaded || importActive(job)}
              onClick={() => void start()}
            >
              {busy ? <Spinner /> : <Download size={16} />}
              {uncertain
                ? "Відновити той самий запит"
                : job
                  ? "Новий імпорт із Prom"
                  : "Отримати товари з Prom"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
