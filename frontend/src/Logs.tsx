import { showError } from "./notices";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  Clock3,
  Download,
  RefreshCw,
  Search,
} from "lucide-react";
import toast from "react-hot-toast";
import { download, request, workspacePath } from "./api";
import { Spinner, Status } from "./components";
import type { Log, Workspace } from "./types";
import { eventSeverity } from "./errorLevels";

type Filters = {
  q: string;
  status: string;
  destination: string;
  date_from: string;
  date_to: string;
};
type LogPage = {
  items: Log[];
  total: number;
  offset: number;
  limit: number;
  counts: {
    total: number;
    success: number;
    attention: number;
    pending: number;
  };
  export_limit: number;
};
const emptyFilters: Filters = {
  q: "",
  status: "all",
  destination: "",
  date_from: "",
  date_to: "",
};
const channels = [
  ["catalog", "Каталог"],
  ["review", "Перевірка"],
  ["ai", "AI-генерація"],
  ["xlsx", "Excel"],
  ["csv", "CSV"],
  ["google_sheets", "Google Sheets"],
  ["prom", "Prom.ua"],
  ["prom_api", "Prom.ua API"],
  ["supplier_import", "Імпорт постачальника"],
  ["prom_import", "Імпорт із Prom.ua"],
  ["xml_prom", "XML · Prom.ua"],
  ["xml_rozetka", "XML · Rozetka"],
  ["xml_allo", "XML · Allo"],
  ["xml_generic", "XML · Загальний YML"],
  ["subscription", "Підписка"],
];
const dateFormat = new Intl.DateTimeFormat("uk-UA", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "UTC",
});

function query(filters: Filters, offset?: number) {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value && value !== "all") params.set(key, value);
  });
  if (offset !== undefined) {
    params.set("offset", String(offset));
    params.set("limit", "50");
  }
  return params.toString();
}

export function Logs({ workspace }: { workspace: Workspace }) {
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<LogPage | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState<string | null>(null);
  const exportLock = useRef(false);
  const sequence = useRef(0);
  const scope = workspacePath(workspace.id);
  const invalidDates = Boolean(
    filters.date_from && filters.date_to && filters.date_from > filters.date_to,
  );
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((previous) => ({ ...previous, q: search.trim() }));
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);
  const load = useCallback(async () => {
    const id = ++sequence.current;
    if (invalidDates) {
      setData(null);
      setLoading(false);
      setError("Початкова дата має бути не пізніше кінцевої");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const next = await request<LogPage>(
        scope + "/logs/page?" + query(filters, offset),
      );
      if (id !== sequence.current) return;
      if (offset > 0 && offset >= next.total) {
        setOffset(Math.max(0, Math.floor((next.total - 1) / 50) * 50));
        return;
      }
      setData(next);
    } catch (cause) {
      if (id === sequence.current) {
        setData(null);
        setError((cause as Error).message);
      }
    } finally {
      if (id === sequence.current) setLoading(false);
    }
  }, [scope, filters, offset, invalidDates]);
  useEffect(() => {
    void load();
    return () => {
      sequence.current++;
    };
  }, [load]);
  useEffect(() => {
    const listener = () => {
      void load();
    };
    window.addEventListener("catalog-updated", listener);
    return () => window.removeEventListener("catalog-updated", listener);
  }, [load]);
  function change(key: keyof Filters, value: string) {
    setFilters((previous) => ({ ...previous, [key]: value }));
    setOffset(0);
  }
  const pendingSearch = search.trim() !== filters.q;
  const tooLarge = Boolean(data && data.total > data.export_limit);
  async function exportLog(format: "xlsx" | "csv") {
    if (
      exportLock.current ||
      !data?.total ||
      loading ||
      pendingSearch ||
      tooLarge ||
      invalidDates
    )
      return;
    exportLock.current = true;
    setExporting(format);
    try {
      await download(
        scope + "/logs/export/" + format + "?" + query(filters),
        `SKU-PRIM-Log-${new Date().toISOString().slice(0, 10)}.${format}`,
      );
      toast.success("Журнал завантажено", { id: "log-export" });
    } catch (cause) {
      showError(cause, { id: "log-export" });
    } finally {
      exportLock.current = false;
      setExporting(null);
    }
  }
  return (
    <>
      <div className="flex flex-wrap gap-4 items-end justify-between">
        <div>
          <div className="section-kicker">ПРОЗОРИЙ РУХ ДАНИХ</div>
          <h1 className="page-title mt-2">Журнал операцій</h1>
          <p className="text-sm text-muted mt-3">
            Історія обробки та синхронізації. Кожен запис зберігає дані товару
            на момент операції.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            className="btn-secondary"
            disabled={
              Boolean(exporting) ||
              loading ||
              pendingSearch ||
              !data?.total ||
              tooLarge ||
              invalidDates
            }
            onClick={() => exportLog("csv")}
          >
            {exporting === "csv" ? <Spinner /> : <Download size={16} />}Експорт
            CSV
          </button>
          <button
            className="btn-primary"
            disabled={
              Boolean(exporting) ||
              loading ||
              pendingSearch ||
              !data?.total ||
              tooLarge ||
              invalidDates
            }
            onClick={() => exportLog("xlsx")}
          >
            {exporting === "xlsx" ? <Spinner /> : <Download size={16} />}Експорт
            Excel
          </button>
        </div>
      </div>
      <div
        className="grid sm:grid-cols-3 gap-3 mt-7"
        aria-label="Підсумок журналу"
      >
        {(
          [
            ["success", "Успішні", CheckCircle2, "text-emerald-600"],
            ["attention", "Потребують уваги", CircleAlert, "text-amber-600"],
            ["pending", "Інші стани", Clock3, "text-muted"],
          ] as const
        ).map(([key, label, Icon, color]) => (
          <div className="panel p-4 flex items-center gap-3" key={key}>
            <Icon size={21} className={color} />
            <div>
              <span className="text-xs text-muted">{label}</span>
              <strong
                className="block text-xl tabular-nums"
                data-testid={`log-count-${key}`}
              >
                {loading || !data
                  ? "—"
                  : data.counts[key].toLocaleString("uk-UA")}
              </strong>
            </div>
          </div>
        ))}
      </div>
      <section
        className="panel mt-5 overflow-hidden"
        aria-label="Фільтри й результати журналу"
      >
        <div className="p-4 space-y-4 border-b border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-end gap-3">
            <label className="field-label flex-1 min-w-56">
              Пошук у журналі
              <span className="log-search-control">
                <Search size={16} className="text-muted shrink-0" />
                <input
                  className="bg-transparent outline-none w-full text-sm"
                  value={search}
                  maxLength={200}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Артикул, штрихкод, назва або помилка…"
                />
              </span>
            </label>
            <label className="field-label min-w-44">
              Статус
              <select
                aria-label="Статус"
                className="input"
                value={filters.status}
                onChange={(event) => change("status", event.target.value)}
              >
                {[
                  ["all", "Усі статуси"],
                  ["success", "Успішні"],
                  ["attention", "Потребують уваги"],
                  ["error", "Помилки"],
                  ["missing", "Неповні дані"],
                  ["unknown", "Доставка невідома"],
                  ["pending", "Інші стани"],
                ].map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-label min-w-36">
              Канал
              <select
                aria-label="Канал"
                className="input"
                value={filters.destination}
                onChange={(event) => change("destination", event.target.value)}
              >
                <option value="">Усі канали</option>
                {channels.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-label">
              Від (UTC)
              <input
                className="input"
                type="date"
                value={filters.date_from}
                onChange={(event) => change("date_from", event.target.value)}
              />
            </label>
            <label className="field-label">
              До (UTC)
              <input
                className="input"
                type="date"
                value={filters.date_to}
                onChange={(event) => change("date_to", event.target.value)}
              />
            </label>
            <button
              className="icon-btn mb-1"
              aria-label="Оновити журнал"
              disabled={loading}
              onClick={() => {
                void load();
              }}
            >
              <RefreshCw size={17} className={loading ? "animate-spin" : ""} />
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted">
            <span>
              Зелений — успішно · Жовтий — попередження · Червоний — відхилено
              API · Сірий — інформація · Чорний — блокування
            </span>
            <button
              className="text-brand underline"
              onClick={() => {
                setSearch("");
                setFilters(emptyFilters);
                setOffset(0);
              }}
            >
              Скинути фільтри
            </button>
          </div>
        </div>
        {error && (
          <p role="alert" className="error-banner m-4">
            {error}
            {!invalidDates && (
              <button
                className="underline ml-3"
                onClick={() => {
                  void load();
                }}
              >
                Повторити
              </button>
            )}
          </p>
        )}
        {tooLarge && (
          <p role="status" className="draft-banner">
            Для експорту виберіть до{" "}
            {data!.export_limit.toLocaleString("uk-UA")} записів. Звузьте період
            або фільтри.
          </p>
        )}
        <div className="overflow-x-auto">
          <table
            className="data-table min-w-[1250px]"
            aria-label="Історія обробки товарів"
            aria-busy={loading}
          >
            <thead>
              <tr>
                {[
                  "СТАТУС / КАНАЛ",
                  "АРТИКУЛ",
                  "ШТРИХКОД",
                  "НАЗВА",
                  "ВИСОТА, СМ",
                  "ШИРИНА, СМ",
                  "ДОВЖИНА, СМ",
                  "ВАГА, КГ",
                  "ПРИМІТКИ / ПОМИЛКИ",
                ].map((label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!loading &&
                data?.items.map((log) => (
                  <tr
                    key={log.id}
                    className={
                      (log.severity ||
                        eventSeverity(log.status, log.destination)) ===
                      "security"
                        ? "log-security"
                        : (log.severity ||
                              eventSeverity(log.status, log.destination)) ===
                            "critical"
                          ? "log-critical"
                          : log.tone === "attention"
                            ? "log-error"
                            : log.tone === "success"
                              ? "log-success"
                              : ""
                    }
                    data-testid={`log-row-${log.id}`}
                  >
                    <td className="min-w-44">
                      <Status
                        value={log.status}
                        severity={
                          log.severity ||
                          eventSeverity(log.status, log.destination)
                        }
                      />
                      <div className="text-[10px] text-muted mt-2">
                        {channels.find(([id]) => id === log.destination)?.[1] ||
                          log.destination}
                      </div>
                      <time
                        className="text-[10px] text-muted block mt-1"
                        dateTime={log.created_at}
                      >
                        {dateFormat.format(new Date(log.created_at))} UTC
                      </time>
                    </td>
                    <td className="font-mono text-xs">
                      {log.snapshot.sku || "—"}
                    </td>
                    <td className="font-mono text-xs">
                      {log.snapshot.barcode || "—"}
                    </td>
                    <td className="text-sm min-w-48 max-w-64 break-words">
                      {log.snapshot.title || "—"}
                    </td>
                    {(
                      [
                        "height_cm",
                        "width_cm",
                        "length_cm",
                        "weight_kg",
                      ] as const
                    ).map((field) => (
                      <td
                        key={field}
                        className="text-xs text-right tabular-nums"
                      >
                        {log.snapshot[field] ?? "—"}
                      </td>
                    ))}
                    <td className="text-xs min-w-64 max-w-md whitespace-pre-wrap break-words">
                      {log.message}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        {loading && (
          <div
            role="status"
            className="flex gap-2 text-muted text-sm justify-center py-12"
          >
            <Spinner />
            Завантажуємо журнал…
          </div>
        )}
        {!loading && data && !data.items.length && (
          <div className="empty-state">
            <h2 className="font-semibold">
              {data.counts.total
                ? "Немає записів за цим статусом"
                : "Записів не знайдено"}
            </h2>
            <p className="text-sm text-muted mt-2">
              Змініть фільтри або виконайте операцію з товаром.
            </p>
          </div>
        )}
        <footer className="table-footer">
          <span aria-live="polite">
            {data?.total
              ? `${offset + 1}–${Math.min(offset + 50, data.total)} із ${data.total.toLocaleString("uk-UA")}`
              : "0 записів"}
          </span>
          <div className="flex gap-1">
            <button
              className="icon-btn"
              aria-label="Попередня сторінка журналу"
              disabled={loading || offset === 0}
              onClick={() =>
                setOffset((previous) => Math.max(0, previous - 50))
              }
            >
              <ArrowLeft size={16} />
            </button>
            <button
              className="icon-btn"
              aria-label="Наступна сторінка журналу"
              disabled={loading || !data || offset + 50 >= data.total}
              onClick={() => setOffset((previous) => previous + 50)}
            >
              <ArrowRight size={16} />
            </button>
          </div>
        </footer>
      </section>
      <p className="text-xs text-muted mt-4">
        Експорт містить усі записи за поточними фільтрами, включно з іншими
        сторінками. Excel зберігає кольори рядків; CSV містить текстові статуси.
      </p>
    </>
  );
}
