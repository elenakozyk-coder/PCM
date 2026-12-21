import { showError } from "./notices";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, RefreshCw, Send } from "lucide-react";
import toast from "react-hot-toast";
import { ApiError, json, request, workspacePath } from "./api";
import { Spinner, Status } from "./components";
import { PromTokenSettings } from "./PromTokenSettings";
import {
  getPromPreview,
  pushToProm,
  recoverPromSync,
  type PromConnection,
  type PromPreview,
  type PromResult,
} from "./promApi";
import type { User } from "./types";
import { exportValidationErrors, validateExport } from "./exportValidation";

export function PromApiSync({
  workspaceId,
  user,
  cardIds,
  versions,
  onVersionsReviewed,
  busy,
  sharedLock,
  onBusyChange,
  onConfigured,
}: {
  workspaceId: string;
  user: User;
  cardIds: string[];
  versions: Record<string, number>;
  onVersionsReviewed: (versions: Record<string, number>) => void;
  busy: boolean;
  sharedLock: { current: boolean };
  onBusyChange: (busy: boolean) => void;
  onConfigured: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [activated, setActivated] = useState(false);
  return (
    <section className="rounded-xl border border-emerald-200 dark:border-emerald-900 mb-6 overflow-hidden">
      <button
        className="w-full p-4 flex items-center gap-3 text-left bg-emerald-50 dark:bg-emerald-950/30"
        type="button"
        disabled={busy}
        aria-expanded={open}
        onClick={() => {
          setActivated(true);
          setOpen((value) => !value);
        }}
      >
        <Send size={20} className="text-brand" />
        <span className="flex-1">
          <strong className="text-sm block">Prom.ua API Sync</strong>
          <span className="text-[11px] text-muted">
            Пряме оновлення без XML · до 50 товарів
          </span>
        </span>
        <ChevronDown size={17} className={open ? "rotate-180" : ""} />
      </button>
      {activated && (
        <div className="p-4" hidden={!open}>
          <PromSyncContent
            workspaceId={workspaceId}
            user={user}
            cardIds={cardIds}
            versions={versions}
            onVersionsReviewed={onVersionsReviewed}
            busy={busy}
            sharedLock={sharedLock}
            onBusyChange={onBusyChange}
            onConfigured={onConfigured}
          />
        </div>
      )}
    </section>
  );
}

function PromSyncContent({
  workspaceId,
  user,
  cardIds,
  versions,
  onVersionsReviewed,
  busy,
  sharedLock,
  onBusyChange,
  onConfigured,
}: Omit<Parameters<typeof PromApiSync>[0], never>) {
  const [connection, setConnection] = useState<PromConnection | null>(null);
  const [products, setProducts] = useState<PromPreview[]>([]);
  const [ids, setIds] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(!user.is_guest);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<PromResult | null>(null);
  const [expectedVersions, setExpectedVersions] = useState({ ...versions });
  const recovery = useRef<{ key: string; ids: string[] } | null>(null);
  const [recoverable, setRecoverable] = useState(false);
  useEffect(() => {
    setExpectedVersions({ ...versions });
  }, [versions]);
  useEffect(() => {
    if (user.is_guest) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    getPromPreview(workspaceId, cardIds, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setProducts(data.items);
          setIds(
            Object.fromEntries(
              data.items.map((item) => [
                item.card_id,
                item.prom_product_id || "",
              ]),
            ),
          );
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError((cause as Error).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [workspaceId, cardIds, user.is_guest, reload]);
  function accept(next: PromResult) {
    setResult((previous) => ({
      ...next,
      items: [
        ...(previous?.items.filter(
          (item) =>
            !next.items.some((update) => update.card_id === item.card_id),
        ) || []),
        ...next.items,
      ],
    }));
    setRecoverable(
      next.status === "running" ||
        next.items.some((item) => item.status === "unknown"),
    );
    window.dispatchEvent(new Event("catalog-updated"));
    if (next.status === "success")
      toast.success(`Success: ${next.items.length} товарів оновлено в Prom.ua`);
    else if (next.status !== "running")
      showError(
        new ApiError(
          502,
          next.items
            .find((item) => item.status !== "success")
            ?.message.slice(0, 160) || "Перевірте результати Prom API",
        ),
      );
  }
  async function push() {
    if (
      sharedLock.current ||
      !connection?.configured ||
      recoverable ||
      user.is_guest ||
      loading ||
      !products.length ||
      cardIds.length > 50
    )
      return;
    const targetIds = result
      ? result.items
          .filter((item) => item.status === "error")
          .map((item) => item.card_id)
      : cardIds;
    if (!targetIds.length) return;
    if (
      targetIds.some(
        (id) =>
          !Number.isSafeInteger(expectedVersions[id]) ||
          expectedVersions[id] < 1,
      )
    ) {
      setError("Оновіть каталог перед підтвердженням товарів");
      return;
    }
    const mappings = Object.fromEntries(
      targetIds
        .filter((id) => ids[id]?.trim())
        .map((id) => [id, ids[id].trim()]),
    );
    if (
      Object.values(mappings).some(
        (id) =>
          !/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n,
      )
    ) {
      setError("ID Prom має бути додатним цілим числом");
      return;
    }
    sharedLock.current = true;
    onBusyChange(true);
    setError("");
    let sent = false;
    try {
      const validation = await validateExport(
        workspaceId,
        targetIds,
        ["prom"],
      );
      const validationErrors = exportValidationErrors(validation);
      if (!validation.valid) {
        setError(validationErrors.join("\n"));
        return;
      }
      const review = await request<{ versions: Record<string, number> }>(
        workspacePath(workspaceId, "/products/review"),
        json("POST", {
          card_ids: targetIds,
          versions: Object.fromEntries(
            targetIds.map((id) => [id, expectedVersions[id]]),
          ),
        }),
      );
      setExpectedVersions(review.versions);
      onVersionsReviewed(review.versions);
      window.dispatchEvent(new Event("catalog-updated"));
      const key = crypto.randomUUID();
      recovery.current = { key, ids: targetIds };
      sent = true;
      accept(await pushToProm(workspaceId, targetIds, key, mappings));
    } catch (cause) {
      const uncertain =
        sent &&
        (!(cause instanceof ApiError) ||
          cause.status === 0 ||
          cause.status >= 500 ||
          cause.status === 409);
      setRecoverable(uncertain);
      setError(
        uncertain
          ? "Відповідь втрачена або операція ще триває. Перевірте результат без повторного надсилання товарів."
          : (cause as Error).message,
      );
      showError(cause);
    } finally {
      sharedLock.current = false;
      onBusyChange(false);
    }
  }
  async function recover() {
    if (sharedLock.current || !recovery.current) return;
    sharedLock.current = true;
    onBusyChange(true);
    setError("");
    try {
      const next = await recoverPromSync(
        workspaceId,
        recovery.current.key,
        recovery.current.ids,
      );
      accept(next);
      if (next.status === "running")
        setError(
          "Синхронізація ще виконується. Перевірте результат трохи пізніше",
        );
      if (next.status === "unknown")
        setError(
          "Prom не підтвердив доставку. Перевірте товари в кабінеті Prom перед новим надсиланням",
        );
    } catch (cause) {
      setError((cause as Error).message);
      if (cause instanceof ApiError && cause.status === 404) {
        recovery.current = null;
        setRecoverable(false);
      }
    } finally {
      sharedLock.current = false;
      onBusyChange(false);
    }
  }
  const retry = result?.items.some((item) => item.status === "error");
  return (
    <>
      <PromTokenSettings
        workspaceId={workspaceId}
        user={user}
        compact
        busy={busy}
        sharedLock={sharedLock}
        onBusyChange={onBusyChange}
        onConnectionChange={setConnection}
        onSaved={() => {
          setIds({});
          onConfigured();
        }}
      />
      {!user.is_guest && (
        <>
          <p className="text-xs text-muted leading-6 mt-4">
            Оновлюються назва, опис і ціна існуючого товару. Вкажіть ID Prom або
            залиште поле порожнім, якщо зовнішній ID товару в Prom дорівнює SKU.
            Артикул і фото в Prom залишаються без змін.
          </p>
          {loading ? (
            <p className="text-xs text-muted flex gap-2 items-center mt-3">
              <Spinner /> Готуємо зіставлення…
            </p>
          ) : products.length > 0 ? (
            <ul
              className="space-y-2 mt-3 max-h-56 overflow-auto"
              aria-label="Зіставлення товарів Prom"
            >
              {products.map((product) => (
                <li
                  className="rounded-lg p-3 bg-slate-50 dark:bg-slate-900"
                  key={product.card_id}
                >
                  <span className="text-xs font-semibold block">
                    {product.sku}
                  </span>
                  <span className="text-xs text-muted block truncate">
                    {product.title}
                  </span>
                  <input
                    className="input text-xs mt-2"
                    aria-label={`ID Prom для ${product.sku}`}
                    placeholder="ID Prom · інакше external_id = SKU"
                    inputMode="numeric"
                    maxLength={19}
                    value={ids[product.card_id] || ""}
                    disabled={
                      busy ||
                      result?.items.some(
                        (item) =>
                          item.card_id === product.card_id &&
                          item.status !== "error",
                      )
                    }
                    onChange={(event) =>
                      setIds((previous) => ({
                        ...previous,
                        [product.card_id]: event.target.value,
                      }))
                    }
                  />
                </li>
              ))}
            </ul>
          ) : (
            <button
              type="button"
              className="text-xs text-brand underline mt-2"
              onClick={() => setReload((value) => value + 1)}
            >
              Повторити завантаження товарів
            </button>
          )}
          {cardIds.length > 50 && (
            <p className="error-banner mt-3 text-xs">
              Виберіть до 50 товарів для одного запуску Prom API.
            </p>
          )}
          {error && (
            <p
              className="error-banner mt-3 text-xs whitespace-pre-line"
              role="alert"
            >
              {error}
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-primary w-full justify-center"
              disabled={
                busy ||
                loading ||
                !connection?.configured ||
                !products.length ||
                recoverable ||
                cardIds.length > 50 ||
                Boolean(result && !retry)
              }
              onClick={() => {
                void push();
              }}
            >
              {busy ? <Spinner /> : <Send size={16} />}
              {retry ? "Повторити помилкові SKU" : "Push to Prom.ua"}
            </button>
            {recoverable && (
              <button
                type="button"
                className="btn-secondary text-xs w-full justify-center"
                disabled={busy}
                onClick={() => {
                  void recover();
                }}
              >
                <RefreshCw size={14} /> Перевірити результат Prom API
              </button>
            )}
          </div>
          {result && (
            <ul className="space-y-2 mt-4" aria-label="Результати Prom API">
              {result.items.map((item) => (
                <li
                  key={item.card_id}
                  className={`p-3 rounded-lg text-xs ${item.status === "success" ? "bg-emerald-50 dark:bg-emerald-950/40" : item.status === "error" ? "bg-red-50 dark:bg-red-950/30" : "bg-amber-50 dark:bg-amber-950/30"}`}
                  data-testid={`prom-api-result-${item.card_id}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <strong>{item.sku}</strong>
                    <Status
                      value={item.status}
                      severity={
                        item.status === "error"
                          ? "critical"
                          : item.status === "unknown"
                            ? "warning"
                            : "info"
                      }
                    />
                  </div>
                  <p className="leading-5 mt-2 whitespace-pre-wrap break-words">
                    {item.message}
                  </p>
                  {item.retry_after != null && (
                    <p className="mt-1 text-muted">
                      Повторіть не раніше ніж через {item.retry_after} с.
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
