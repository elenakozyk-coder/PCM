import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  RefreshCw,
  UploadCloud,
  X,
} from "lucide-react";
import toast from "react-hot-toast";
import { ApiError } from "./api";
import { Modal, Spinner } from "./components";
import {
  cancelImport,
  deleteImport,
  downloadImportReport,
  downloadSupplierTemplate,
  getImport,
  importHistory,
  importGoogleSheets,
  importLabels,
  importRows,
  isImportActive,
  isImportEditable,
  mappingSignature,
  previewImport,
  startImport,
  uploadSupplierFile,
  validateSupplierFile,
  type ImportHistory,
  type ImportJob,
  type ImportMode,
  type ImportRow,
} from "./supplierImportsApi";
import type { User, Workspace } from "./types";

export function SupplierImports({
  user,
  workspace,
  disabled,
  onChanged,
}: {
  user: User;
  workspace: Workspace;
  disabled: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [activated, setActivated] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  return (
    <>
      <button
        type="button"
        className="btn-secondary"
        data-action="imports"
        disabled={disabled || user.is_guest}
        title={
          user.is_guest
            ? "Імпорт постачальників доступний у зареєстрованому акаунті"
            : undefined
        }
        onClick={() => {
          setActivated(true);
          setOpen(true);
        }}
      >
        <UploadCloud size={16} />{" "}
        {progress === null ? "Імпорт постачальника" : `Імпорт · ${progress}%`}
      </button>
      {activated && (
        <ImportController
          workspace={workspace}
          open={open}
          onClose={() => setOpen(false)}
          onChanged={onChanged}
          onProgress={setProgress}
        />
      )}
    </>
  );
}

function ImportController({
  workspace,
  open,
  onClose,
  onChanged,
  onProgress,
}: {
  workspace: Workspace;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
  onProgress: (value: number | null) => void;
}) {
  const [history, setHistory] = useState<ImportHistory | null>(null);
  const [job, setJob] = useState<ImportJob | null>(null);
  const jobRef = useRef(job);
  const [file, setFile] = useState<File | null>(null);
  const [supplier, setSupplier] = useState("");
  const [headerRow, setHeaderRow] = useState(1);
  const [sheetName, setSheetName] = useState("");
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<ImportMode>("create_only");
  const [currency, setCurrency] = useState("UAH");
  const [skipInvalid, setSkipInvalid] = useState(true);
  const [advanced, setAdvanced] = useState(false);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [rowsTotal, setRowsTotal] = useState(0);
  const [rowsError, setRowsError] = useState("");
  const [rowsLoading, setRowsLoading] = useState(false);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [offset, setOffset] = useState(0);
  const [rowsReload, setRowsReload] = useState(0);
  const requestKey = useRef<string | null>(null);
  const seen = useRef<{ id: string; done: number; status: string } | null>(
    null,
  );
  const callbacks = useRef({ onChanged, onProgress });
  callbacks.current = { onChanged, onProgress };
  const loadHistory = useCallback(async () => {
    const next = await importHistory(workspace.id);
    setHistory(next);
    return next;
  }, [workspace.id]);
  const accept = useCallback((next: ImportJob, reset = false) => {
    const previous = jobRef.current;
    jobRef.current = next;
    setJob(next);
    if (reset) {
      setMapping(next.mapping);
      setMode(next.mode);
      setCurrency(next.currency);
      setOffset(0);
      setErrorsOnly(false);
      setUncertain(false);
      requestKey.current = null;
    }
    callbacks.current.onProgress(
      isImportActive(next.status)
        ? Math.floor((next.done / Math.max(1, next.total)) * 100)
        : null,
    );
    if (
      previous?.id === next.id &&
      isImportActive(previous.status) &&
      (next.done !== previous.done || !isImportActive(next.status))
    )
      callbacks.current.onChanged();
    if (
      seen.current?.id === next.id &&
      isImportActive(seen.current.status) &&
      !isImportActive(next.status)
    ) {
      if (next.status === "completed" && !next.errors)
        toast.success(
          `Імпорт завершено: додано ${next.created}, оновлено ${next.updated}`,
        );
      else if (next.status !== "cancelled")
        toast.error(next.message || "Перевірте звіт імпорту");
    }
    seen.current = { id: next.id, done: next.done, status: next.status };
  }, []);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    loadHistory()
      .then(async (next) => {
        if (!jobRef.current && next.active) {
          const active = await getImport(workspace.id, next.active.id);
          if (!cancelled) accept(active, true);
        }
      })
      .catch((cause) => {
        if (!cancelled) setError((cause as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [open, loadHistory, accept, workspace.id]);
  useEffect(() => {
    if (!job || !isImportActive(job.status)) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await getImport(workspace.id, job!.id, controller.signal);
        if (controller.signal.aborted) return;
        accept(next);
        setError("");
        if (!isImportActive(next.status)) {
          void loadHistory().catch(() => {});
          return;
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(
          "Немає оновлень прогресу. Імпорт може продовжуватися на сервері. " +
            (cause as Error).message,
        );
      }
      timer = setTimeout(poll, 1500);
    }
    timer = setTimeout(poll, 500);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [job?.id, job?.status, workspace.id, accept, loadHistory]);
  useEffect(() => {
    if (!open || !job || job.status === "uploaded") {
      setRows([]);
      return;
    }
    const controller = new AbortController();
    setRowsLoading(true);
    setRowsError("");
    importRows(workspace.id, job.id, errorsOnly, offset, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) {
          setRows(next.items);
          setRowsTotal(next.total);
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setRowsError((cause as Error).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setRowsLoading(false);
      });
    return () => controller.abort();
  }, [
    open,
    job?.id,
    job?.revision,
    job?.done,
    job?.status,
    errorsOnly,
    offset,
    rowsReload,
    workspace.id,
  ]);
  async function act(action: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  function choose(next: File) {
    const issue = validateSupplierFile(next);
    if (issue) {
      setFile(null);
      setError(issue);
      return;
    }
    setFile(next);
    setError("");
  }
  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!file) {
      setError("Оберіть файл постачальника");
      return;
    }
    await act(async () => {
      const next = await uploadSupplierFile(
        workspace.id,
        file,
        supplier.trim(),
        headerRow,
        sheetName.trim(),
      );
      accept(next, true);
      setFile(null);
      await loadHistory();
    });
  }
  async function importSheets() {
    await act(async () => {
      const next = await importGoogleSheets(workspace.id, headerRow);
      accept(next, true);
      await loadHistory();
    });
  }
  async function begin() {
    if (!job) return;
    await act(async () => {
      requestKey.current ||= crypto.randomUUID();
      try {
        accept(
          await startImport(workspace.id, job, requestKey.current, skipInvalid),
        );
        setUncertain(false);
        await loadHistory();
      } catch (cause) {
        if (
          !(cause instanceof ApiError) ||
          cause.status === 0 ||
          cause.status >= 500
        ) {
          setUncertain(true);
          throw new Error(
            "Відповідь втрачена. Перевірте стан; повторне підтвердження цього імпорту не створить дублікати",
          );
        }
        throw cause;
      }
    });
  }
  async function recover() {
    if (!job) return;
    await act(async () => {
      const next = await getImport(workspace.id, job.id);
      accept(next);
      if (next.status !== "ready") setUncertain(false);
      setRowsReload((value) => value + 1);
      await loadHistory();
    });
  }
  const editable = job && isImportEditable(job.status) && job.can_manage;
  const dirtyMapping = job
    ? mappingSignature(mapping, mode, currency) !==
      mappingSignature(job.mapping, job.mode, job.currency)
    : false;
  const canStart =
    !rowsLoading &&
    !rowsError &&
    job?.status === "ready" &&
    job.can_manage &&
    !dirtyMapping &&
    Boolean(job.summary.create + job.summary.update) &&
    job.summary.create <= job.sku_remaining &&
    (skipInvalid || !job.summary.error);
  const active = job && isImportActive(job.status);
  const basic = new Set([
    "sku",
    "title",
    "price",
    "description",
    "currency",
    "barcode",
  ]);
  if (!open) return null;
  return (
    <Modal
      title="Імпорт товарів постачальника"
      wide
      busy={busy}
      onClose={onClose}
    >
      <p className="text-sm text-muted leading-6 mb-5">
        Завантажте прайс, зіставте колонки й перевірте результат. Товари
        потраплять у чернетки вашого каталогу.
      </p>
      {error && (
        <p role="alert" className="error-banner mb-4">
          {error}
        </p>
      )}
      {!job ? (
        <>
          <form onSubmit={upload} className="space-y-4">
            <fieldset disabled={busy} className="min-w-0 space-y-4">
              <label className="field-label">
                Постачальник
                <input
                  className="input w-full"
                  required
                  minLength={2}
                  maxLength={120}
                  value={supplier}
                  onChange={(event) => setSupplier(event.target.value)}
                  placeholder="Назва компанії або прайсу"
                />
              </label>
              <div
                className={`rounded-xl border-2 border-dashed p-6 text-center ${drag ? "border-brand bg-emerald-50 dark:bg-emerald-950/30" : "border-slate-200 dark:border-slate-700"}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  if (!busy) setDrag(true);
                }}
                onDragLeave={() => setDrag(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDrag(false);
                  if (!busy && event.dataTransfer.files[0])
                    choose(event.dataTransfer.files[0]);
                }}
              >
                <FileSpreadsheet
                  className="text-brand mx-auto mb-3"
                  size={30}
                  aria-hidden="true"
                />
                <label className="text-sm text-brand font-semibold cursor-pointer">
                  {file ? file.name : "Оберіть або перетягніть файл"}
                  <input
                    className="sr-only"
                    aria-label="Файл постачальника"
                    type="file"
                    accept=".xlsx,.csv,.xml,.yml"
                    onChange={(event) => {
                      if (event.target.files?.[0])
                        choose(event.target.files[0]);
                      event.target.value = "";
                    }}
                  />
                </label>
                <p className="text-xs text-muted mt-2">
                  XLSX · CSV · XML/YML · до 10 МБ та 30 000 товарів
                </p>
                {file && (
                  <button
                    className="text-xs text-muted underline mt-2"
                    type="button"
                    onClick={() => setFile(null)}
                  >
                    Обрати інший файл
                  </button>
                )}
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <label className="field-label">
                  Рядок заголовків
                  <input
                    className="input w-full"
                    type="number"
                    min={1}
                    max={50}
                    value={headerRow}
                    required
                    onChange={(event) =>
                      setHeaderRow(Number(event.target.value))
                    }
                  />
                </label>
                <label className="field-label">
                  Аркуш Excel, необов’язково
                  <input
                    className="input w-full"
                    maxLength={31}
                    value={sheetName}
                    onChange={(event) => setSheetName(event.target.value)}
                    placeholder="Перший аркуш"
                  />
                </label>
              </div>
              <button
                type="submit"
                className="btn-primary w-full justify-center"
                disabled={!file}
              >
                {busy ? <Spinner /> : <UploadCloud size={16} />} Прочитати файл
              </button>
            </fieldset>
          </form>
          <button
            type="button"
            className="text-xs text-brand underline mt-4"
            disabled={busy}
            onClick={() => act(() => downloadSupplierTemplate(workspace.id))}
          >
            Завантажити шаблон CSV
          </button>
          <button
            type="button"
            className="btn-secondary w-full justify-center mt-4"
            disabled={busy}
            onClick={() => void importSheets()}
          >
            <FileSpreadsheet size={16} /> Google Таблиці → PCM
          </button>
        </>
      ) : (
        <>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-900 p-4 mb-5">
            <div className="flex flex-wrap justify-between gap-3">
              <strong className="text-sm break-all">{job.filename}</strong>
              <span className="text-xs text-brand font-semibold">
                {importLabels[job.status]}
              </span>
            </div>
            <p className="text-xs text-muted mt-2">
              {job.supplier_name} · {job.total.toLocaleString("uk-UA")} записів
              · {job.source_note}
            </p>
          </div>
          {editable && (
            <fieldset
              disabled={busy || uncertain}
              className="min-w-0 space-y-4"
            >
              <div className="grid sm:grid-cols-2 gap-3">
                <label className="field-label">
                  Режим імпорту
                  <select
                    className="input w-full"
                    value={mode}
                    onChange={(event) =>
                      setMode(event.target.value as ImportMode)
                    }
                  >
                    <option value="create_only">Лише додати нові SKU</option>
                    <option value="upsert">Додати та оновити за SKU</option>
                    <option value="update_only">Лише оновити наявні SKU</option>
                  </select>
                </label>
                <label className="field-label">
                  Валюта нових товарів
                  <input
                    className="input w-full uppercase"
                    value={currency}
                    maxLength={3}
                    pattern="[A-Z]{3}"
                    onChange={(event) =>
                      setCurrency(event.target.value.toUpperCase())
                    }
                  />
                </label>
              </div>
              <p className="text-xs text-muted leading-5">
                Порожні клітинки та непов’язані колонки зберігають попередні
                дані. Дублікати SKU у файлі не імпортуються.
              </p>
              <div className="grid sm:grid-cols-2 gap-3">
                {job.fields
                  .filter((field) => advanced || basic.has(field.key))
                  .map((field) => (
                    <label className="field-label" key={field.key}>
                      {field.label}
                      {field.key === "sku" ||
                      (field.key === "title" && mode !== "update_only")
                        ? " *"
                        : ""}
                      <select
                        className="input w-full min-w-0"
                        aria-label={`Колонка: ${field.label}`}
                        value={mapping[field.key] || ""}
                        onChange={(event) =>
                          setMapping((previous) => {
                            const next = { ...previous };
                            if (event.target.value)
                              next[field.key] = event.target.value;
                            else delete next[field.key];
                            return next;
                          })
                        }
                      >
                        <option value="">Не імпортувати поле</option>
                        {job.columns.map((column, index) => (
                          <option value={column.key} key={column.key}>
                            {index + 1}. {column.label}
                            {column.sample
                              ? ` · ${column.sample.slice(0, 35)}`
                              : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
              </div>
              <button
                type="button"
                className="text-xs text-brand underline"
                onClick={() => setAdvanced((value) => !value)}
              >
                {advanced
                  ? "Сховати додаткові поля"
                  : `Додаткові поля · пов’язано ${Object.keys(mapping).filter((key) => !basic.has(key)).length}`}
              </button>
              <button
                type="button"
                className="btn-secondary w-full justify-center"
                disabled={
                  !mapping.sku ||
                  (mode !== "update_only" && !mapping.title) ||
                  !/^[A-Z]{3}$/.test(currency)
                }
                onClick={() =>
                  act(async () => {
                    accept(
                      await previewImport(
                        workspace.id,
                        job.id,
                        mapping,
                        mode,
                        currency,
                      ),
                      true,
                    );
                  })
                }
              >
                {busy ? <Spinner /> : <CheckCircle2 size={16} />} Перевірити
                рядки
              </button>
            </fieldset>
          )}
          {job.status !== "uploaded" && (
            <>
              <div
                className="grid grid-cols-2 sm:grid-cols-4 gap-3 my-5"
                aria-label="Підсумок імпорту"
              >
                {(isImportEditable(job.status)
                  ? [
                      ["Додати", job.summary.create],
                      ["Оновити", job.summary.update],
                      ["Пропустити", job.summary.skip],
                      ["Помилки", job.summary.error],
                    ]
                  : [
                      ["Додано", job.created],
                      ["Оновлено", job.updated],
                      ["Пропущено", job.skipped],
                      ["Помилки", job.errors],
                    ]
                ).map(([label, value]) => (
                  <div
                    key={label}
                    className={`rounded-xl p-3 ${label === "Помилки" && Number(value) > 0 ? "bg-amber-50 dark:bg-amber-950/30" : "bg-slate-50 dark:bg-slate-900"}`}
                  >
                    <span className="text-xs text-muted block">{label}</span>
                    <strong className="text-xl mt-1 block">
                      {Number(value).toLocaleString("uk-UA")}
                    </strong>
                  </div>
                ))}
              </div>
              {isImportEditable(job.status) ? (
                <>
                  <p
                    className={`text-xs mb-3 ${job.summary.create > job.sku_remaining ? "text-amber-700 dark:text-amber-300" : "text-muted"}`}
                  >
                    Доступно {job.sku_remaining.toLocaleString("uk-UA")} нових
                    SKU за тарифом. Нові та оновлені картки потребуватимуть
                    перевірки перед експортом.
                  </p>
                  {dirtyMapping && (
                    <p className="text-xs text-amber-700 dark:text-amber-300 mb-3">
                      Зіставлення змінено. Перевірте рядки повторно.
                    </p>
                  )}
                  <label className="flex gap-2 items-start text-xs text-muted mb-4">
                    <input
                      type="checkbox"
                      checked={skipInvalid}
                      disabled={busy || uncertain}
                      onChange={(event) => setSkipInvalid(event.target.checked)}
                    />
                    Імпортувати коректні рядки, а помилки залишити у звіті
                  </label>
                  <button
                    type="button"
                    className="btn-primary w-full justify-center"
                    disabled={busy || !canStart}
                    onClick={() => void begin()}
                  >
                    {busy ? <Spinner /> : <UploadCloud size={16} />}
                    {uncertain
                      ? "Повторити підтвердження імпорту"
                      : "Підтвердити та імпортувати"}
                  </button>
                </>
              ) : (
                <>
                  <div
                    role="progressbar"
                    aria-label="Прогрес імпорту"
                    aria-valuenow={job.done}
                    aria-valuemin={0}
                    aria-valuemax={job.total}
                    className="progress-track my-3"
                  >
                    <div
                      style={{
                        width: `${(job.done / Math.max(1, job.total)) * 100}%`,
                      }}
                    />
                  </div>
                  <p className="text-xs text-muted mb-3">
                    Оброблено {job.done.toLocaleString("uk-UA")} із{" "}
                    {job.total.toLocaleString("uk-UA")}.{" "}
                    {active
                      ? "Можна закрити вікно — обробка продовжиться на сервері."
                      : job.message}
                  </p>
                  {active && job.can_manage && (
                    <button
                      type="button"
                      className="btn-secondary text-xs"
                      disabled={busy}
                      onClick={() =>
                        act(async () => {
                          accept(await cancelImport(workspace.id, job.id));
                          await loadHistory();
                        })
                      }
                    >
                      <X size={14} /> Зупинити імпорт
                    </button>
                  )}
                </>
              )}
              <div className="flex flex-wrap gap-3 my-4">
                <button
                  type="button"
                  className="btn-secondary text-xs"
                  disabled={busy}
                  onClick={() =>
                    act(() => downloadImportReport(workspace.id, job.id, false))
                  }
                >
                  <Download size={14} /> Звіт CSV
                </button>
                <button
                  type="button"
                  className="btn-secondary text-xs"
                  disabled={busy || !(job.errors || job.summary.error)}
                  onClick={() =>
                    act(() =>
                      downloadImportReport(workspace.id, job.id, true, "xlsx"),
                    )
                  }
                >
                  Помилки Excel
                </button>
                <button
                  type="button"
                  className="text-xs text-brand underline flex gap-1 items-center"
                  disabled={busy}
                  onClick={() => void recover()}
                >
                  <RefreshCw size={13} /> Перевірити стан
                </button>
              </div>
              <label className="flex gap-2 text-xs text-muted my-3">
                <input
                  type="checkbox"
                  checked={errorsOnly}
                  onChange={(event) => {
                    setErrorsOnly(event.target.checked);
                    setOffset(0);
                  }}
                />{" "}
                Лише помилки
              </label>
              {rowsError && (
                <p role="alert" className="error-banner text-xs">
                  {rowsError}
                  <button
                    className="underline ml-2"
                    onClick={() => setRowsReload((value) => value + 1)}
                  >
                    Повторити
                  </button>
                </p>
              )}
              <div
                className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800"
                aria-busy={rowsLoading}
              >
                <table
                  className="data-table text-xs"
                  aria-label="Рядки імпорту"
                >
                  <thead>
                    <tr>
                      <th>ЗАПИС</th>
                      <th>SKU / НАЗВА</th>
                      <th className="text-right">ЦІНА</th>
                      <th>РЕЗУЛЬТАТ</th>
                      <th>ПРИМІТКИ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr
                        key={row.row_number}
                        className={
                          row.status === "error"
                            ? "bg-amber-50 dark:bg-amber-950/30"
                            : ["created", "updated"].includes(row.status)
                              ? "bg-emerald-50 dark:bg-emerald-950/30"
                              : ""
                        }
                      >
                        <td>{row.row_number}</td>
                        <td className="min-w-40">
                          <strong>{row.sku || "—"}</strong>
                          <span className="block text-muted mt-1 max-w-60 truncate">
                            {row.title}
                          </span>
                        </td>
                        <td className="text-right whitespace-nowrap">
                          {row.price == null
                            ? "—"
                            : `${row.price}${row.currency ? " " + row.currency : ""}`}
                        </td>
                        <td>
                          {importLabels[
                            row.status === "pending" ? row.action : row.status
                          ] || row.status}
                        </td>
                        <td className="min-w-56 max-w-80 text-muted whitespace-normal">
                          {row.message}
                        </td>
                      </tr>
                    ))}
                    {!rows.length && !rowsLoading && (
                      <tr>
                        <td colSpan={5} className="text-muted text-center p-5">
                          {errorsOnly ? "Помилок не знайдено" : "Немає рядків"}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between mt-3 text-xs text-muted">
                <span>
                  {rowsTotal ? offset + 1 : 0}–
                  {Math.min(offset + 20, rowsTotal)} із {rowsTotal}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Попередні рядки імпорту"
                    disabled={!offset || rowsLoading}
                    onClick={() =>
                      setOffset((value) => Math.max(0, value - 20))
                    }
                  >
                    <ArrowLeft size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Наступні рядки імпорту"
                    disabled={offset + 20 >= rowsTotal || rowsLoading}
                    onClick={() => setOffset((value) => value + 20)}
                  >
                    <ArrowRight size={15} />
                  </button>
                </div>
              </div>
            </>
          )}
          <div className="flex flex-wrap gap-4 mt-6 border-t border-slate-200 dark:border-slate-800 pt-4">
            <button
              type="button"
              className="text-xs text-brand underline"
              disabled={busy || Boolean(active)}
              onClick={() => {
                jobRef.current = null;
                setJob(null);
                setError("");
                setUncertain(false);
                requestKey.current = null;
              }}
            >
              Інший файл
            </button>
            {job.can_manage && !active && (
              <button
                type="button"
                className="text-xs text-muted underline"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    await deleteImport(workspace.id, job.id);
                    jobRef.current = null;
                    setJob(null);
                    setUncertain(false);
                    setError("");
                    await loadHistory();
                  })
                }
              >
                Видалити запис імпорту
              </button>
            )}
          </div>
        </>
      )}
      <section className="mt-7 border-t border-slate-200 dark:border-slate-800 pt-5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Останні імпорти</h3>
          <button
            type="button"
            className="text-xs text-brand underline"
            disabled={busy}
            onClick={() =>
              act(async () => {
                await loadHistory();
              })
            }
          >
            Оновити історію
          </button>
        </div>
        <div className="space-y-2 mt-3">
          {history?.items.map((item) => (
            <div
              key={item.id}
              className="flex gap-2 items-center rounded-lg bg-slate-50 dark:bg-slate-900 p-3"
            >
              <button
                type="button"
                className="flex-1 min-w-0 text-left"
                disabled={busy || Boolean(active && job?.id !== item.id)}
                onClick={() =>
                  act(async () => {
                    accept(await getImport(workspace.id, item.id), true);
                  })
                }
              >
                <strong className="text-xs block truncate">
                  {item.supplier_name} · {item.filename}
                </strong>
                <span className="text-[11px] text-muted block mt-1">
                  {importLabels[item.status]} · {item.total} записів ·{" "}
                  {new Date(item.created_at).toLocaleDateString("uk-UA")}
                </span>
              </button>
              {item.can_manage && isImportEditable(item.status) && (
                <button
                  type="button"
                  className="icon-btn text-muted"
                  aria-label={`Видалити чернетку ${item.filename}`}
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      await deleteImport(workspace.id, item.id);
                      if (job?.id === item.id) {
                        jobRef.current = null;
                        setJob(null);
                      }
                      await loadHistory();
                    })
                  }
                >
                  <X size={14} />
                </button>
              )}
            </div>
          ))}
        </div>
        {history && !history.items.length && (
          <p className="text-xs text-muted mt-3">Імпортів ще не було.</p>
        )}
        <p className="text-[11px] text-muted mt-4 leading-5">
          Історія файлів і звіти зберігаються 30 днів; журнал операцій
          залишається. Імпорт не публікує товари на маркетплейсах.
        </p>
      </section>
    </Modal>
  );
}
