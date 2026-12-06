import { useEffect, useRef, useState } from "react";
import { Copy, FileCode2, RefreshCw } from "lucide-react";
import toast from "react-hot-toast";
import { Notice } from "./notices";
import { Spinner } from "./components";
import {
  createFeed,
  listFeeds,
  rotateFeed,
  updateFeed,
  type Feed,
  type Feeds,
} from "./omnichannelApi";
import type { User, Workspace } from "./types";

const labels: Record<string, string> = {
  prom: "Prom.ua",
  rozetka: "Rozetka",
  allo: "Allo",
  generic: "Загальний YML",
};
export function FeedsPanel({
  workspace,
  user,
  disabled = false,
}: {
  workspace: Workspace;
  user: User;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Feeds | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [destination, setDestination] = useState("prom");
  const [currency, setCurrency] = useState("UAH");
  const lock = useRef(false);
  const reads = useRef(0);
  async function load(signal?: AbortSignal) {
    const sequence = ++reads.current;
    const result = await listFeeds(workspace.id, signal);
    if (!signal?.aborted && sequence === reads.current) {
      setData(result);
      setError("");
    }
  }
  useEffect(() => {
    if (!open || user.is_guest) return;
    const controller = new AbortController();
    const read = () =>
      void load(controller.signal).catch((cause) => {
        if (!controller.signal.aborted) setError(cause.message);
      });
    read();
    const timer = setInterval(read, 5000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [open, workspace.id, user.is_guest]);
  async function action(run: () => Promise<Feed>, message: string) {
    if (lock.current) return;
    lock.current = true;
    reads.current++;
    setBusy(true);
    setError("");
    try {
      await run();
      toast.success(message);
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success("Посилання скопійовано");
    } catch {
      setError("Не вдалося скопіювати. Виділіть і скопіюйте посилання вручну");
    }
  }
  return (
    <section className="panel p-5 mb-5">
      <button
        type="button"
        className="flex items-center justify-between gap-4 w-full text-left"
        aria-expanded={open}
        disabled={disabled || user.is_guest}
        onClick={() => setOpen((value) => !value)}
      >
        <span>
          <strong className="flex gap-2 items-center text-sm">
            <FileCode2 size={17} className="text-brand" /> XML-фіди
            маркетплейсів
          </strong>
          <span className="block text-xs text-muted mt-2">
            Постійні посилання · оновлення раз на годину
          </span>
        </span>
        <span className="text-brand text-sm">{open ? "−" : "+"}</span>
      </button>
      {open && (
        <div className="space-y-4 mt-5">
          <p className="text-xs text-muted leading-5">
            Фід містить усі підтверджені товари з увімкненим каналом на вкладці
            «Ціни та канали». Вибір рядків у таблиці не змінює його склад.
            Загальний YML охоплює весь підтверджений каталог. Першу
            відповідність категорій налаштуйте в кабінеті маркетплейсу.
          </p>
          {error && (
            <Notice severity="warning">
              {error}
              <button
                className="underline ml-2"
                type="button"
                onClick={() =>
                  void load().catch((cause) => setError(cause.message))
                }
              >
                Повторити
              </button>
            </Notice>
          )}
          {!data && !error && (
            <div className="flex gap-2 text-sm text-muted">
              <Spinner /> Отримуємо XML-посилання…
            </div>
          )}
          {data?.local_only && (
            <Notice severity="info">
              Зараз посилання працює лише локально. Для отримання фіда
              маркетплейсом потрібна публічна HTTPS-адреса сервера.
            </Notice>
          )}
          {data && !data.workers_enabled && (
            <Notice severity="warning">
              Фонове формування XML вимкнено. Збережені знімки доступні; нові
              очікують запуску обробника.
            </Notice>
          )}
          {data && (
            <p className="text-xs text-muted">
              Товари оновлюються автоматично раз на годину. Після змін у картках
              наступне оновлення відбудеться за розкладом.
            </p>
          )}
          {data?.items.map((feed) => (
            <article
              key={feed.id}
              className="rounded-xl border border-slate-200 dark:border-slate-700 p-4 space-y-3"
            >
              <div className="flex gap-3 justify-between items-center">
                <h3 className="font-semibold text-sm">
                  {labels[feed.destination]} · {feed.currency}
                </h3>
                <span className="text-xs text-muted">
                  {!feed.enabled
                    ? "Вимкнено"
                    : feed.ready
                      ? "Доступний"
                      : "Очікує формування"}
                </span>
              </div>
              <div className="flex gap-2">
                <input
                  className="input min-w-0 text-xs"
                  aria-label={`Посилання XML ${labels[feed.destination]}`}
                  value={feed.url}
                  readOnly
                />
                <button
                  className="icon-btn shrink-0"
                  type="button"
                  aria-label={`Скопіювати XML ${labels[feed.destination]}`}
                  onClick={() => void copy(feed.url)}
                >
                  <Copy size={15} />
                </button>
              </div>
              <p className="text-xs text-muted">
                {feed.message || "Готуємо перший знімок…"}
              </p>
              {feed.ready && (
                <p className="text-xs">
                  У фіді: {feed.summary.included ?? 0} · Потребують уваги:{" "}
                  {feed.summary.excluded ?? 0}
                </p>
              )}
              {feed.pending_changes && feed.ready && (
                <Notice severity="info">
                  Нові налаштування набудуть чинності під час наступного
                  оновлення. Зараз доступний попередній знімок.
                </Notice>
              )}
              <p className="text-[11px] text-muted">
                Оновлено:{" "}
                {feed.generated_at
                  ? new Date(feed.generated_at).toLocaleString("uk-UA")
                  : "ще не сформовано"}
                <br />
                Наступне оновлення:{" "}
                {new Date(feed.next_refresh_at).toLocaleString("uk-UA")}
              </p>
              {Object.entries({
                ...feed.summary.reasons,
                ...feed.summary.warnings,
              }).length > 0 && (
                <ul className="text-xs text-amber-700 dark:text-amber-300 space-y-1">
                  {Object.entries({
                    ...feed.summary.reasons,
                    ...feed.summary.warnings,
                  }).map(([reason, count]) => (
                    <li key={reason}>
                      {reason}: {count}
                    </li>
                  ))}
                </ul>
              )}
              {data.can_manage && (
                <div className="flex gap-2 flex-wrap items-center">
                  <button
                    className="btn-secondary text-xs"
                    disabled={busy || disabled}
                    onClick={() =>
                      void action(
                        () => updateFeed(workspace.id, feed, !feed.enabled),
                        feed.enabled
                          ? "Доступ до фіда вимкнено"
                          : "Фід увімкнено",
                      )
                    }
                  >
                    {feed.enabled ? "Вимкнути фід" : "Увімкнути фід"}
                  </button>
                  <select
                    className="input w-24 text-xs"
                    aria-label={`Валюта XML ${labels[feed.destination]}`}
                    value={feed.currency}
                    disabled={busy || disabled}
                    onChange={(event) =>
                      void action(
                        () =>
                          updateFeed(
                            workspace.id,
                            feed,
                            feed.enabled,
                            event.target.value,
                          ),
                        "Валюту збережено для наступного оновлення",
                      )
                    }
                  >
                    {["UAH", "EUR", "USD"].map((code) => (
                      <option key={code}>{code}</option>
                    ))}
                  </select>
                  <button
                    className="text-xs underline text-muted"
                    disabled={busy || disabled}
                    onClick={() => {
                      if (
                        window.confirm(
                          "Відкликати поточне посилання й доступ до фото? Нове посилання запрацює під час наступного погодинного оновлення.",
                        )
                      )
                        void action(
                          () => rotateFeed(workspace.id, feed.id),
                          "Попереднє посилання відкликано",
                        );
                    }}
                  >
                    <RefreshCw size={12} className="inline mr-1" /> Замінити
                    посилання
                  </button>
                </div>
              )}
            </article>
          ))}
          {data?.can_manage && (
            <div className="border-t border-slate-200 dark:border-slate-700 pt-4 space-y-3">
              <p className="text-xs text-muted">
                Посилання відкриває доступ до експортованих товарів і їхніх
                фото. Boss може вимкнути його або замінити.
              </p>
              <div className="flex flex-wrap gap-2">
                <select
                  className="input flex-1 min-w-32"
                  aria-label="Канал нового XML-фіда"
                  value={destination}
                  disabled={busy || disabled}
                  onChange={(event) => setDestination(event.target.value)}
                >
                  {Object.entries(labels).map(([id, title]) => (
                    <option value={id} key={id}>
                      {title}
                    </option>
                  ))}
                </select>
                <select
                  className="input w-24"
                  aria-label="Валюта нового XML-фіда"
                  value={currency}
                  disabled={busy || disabled}
                  onChange={(event) => setCurrency(event.target.value)}
                >
                  {["UAH", "EUR", "USD"].map((code) => (
                    <option key={code}>{code}</option>
                  ))}
                </select>
                <button
                  className="btn-primary text-xs"
                  disabled={
                    busy ||
                    disabled ||
                    data.items.some((feed) => feed.destination === destination)
                  }
                  onClick={() =>
                    void action(
                      () => createFeed(workspace.id, destination, currency),
                      "Фід створено. Перший знімок з’явиться після обробки",
                    )
                  }
                >
                  {busy && <Spinner />} Створити XML-фід
                </button>
              </div>
            </div>
          )}
          {data && !data.can_manage && (
            <p className="text-xs text-muted">
              Налаштуваннями й відкликанням посилань керує Boss.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
