import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { json, request, workspacePath, ApiError } from "./api";
import { can } from "./permissions";
import type { Card, Workspace } from "./types";

type Tab = "stock" | "sync" | "reservations" | "ledger";
type Warehouse = { id: string; name: string; location: string; is_active: boolean };
type Family = { id: string; base_name: string };
type Variant = {
  id: string;
  card_id: string;
  family_id: string;
  family_name: string;
  sku: string;
  title: string;
  barcode: string;
  color: string;
  size: string;
  total_available: number;
  total_reserved: number;
  total_on_hand: number;
  sellable_available: number;
};
type Reservation = {
  id: string;
  variant_id: string;
  warehouse_id: string;
  sku: string;
  title: string;
  warehouse_name: string;
  order_id: string;
  quantity: number;
  status: string;
};
type LedgerEntry = {
  id: string;
  created_at: string;
  sku: string;
  title: string;
  warehouse_name: string;
  change_type: string;
  available_delta: number;
  reserved_delta: number;
  notes: string;
};
type SyncTarget = {
  id: string;
  variant_id: string;
  remote_id: string;
  sku: string;
  title: string;
  enabled: boolean;
  status: string;
  acknowledged_quantity: number | null;
};
type Page<T> = { items: T[]; total: number };
type Adjustment = {
  variant_id: string;
  warehouse_id: string;
  quantity_delta: number;
  request_key: string;
  notes: string;
};
type Dialog =
  | { type: "warehouse" }
  | { type: "family" }
  | { type: "variant" }
  | { type: "adjust"; variant: Variant }
  | { type: "details"; variant: Variant }
  | { type: "reserve"; variant: Variant }
  | { type: "fulfill"; reservation: Reservation }
  | { type: "return"; reservation: Reservation }
  | { type: "sync"; variant: Variant; target?: SyncTarget }
  | { type: "uncertain" };

const pageSize = 25;
const pendingStorageKey = (workspaceId: string) =>
  `pcm-inventory-pending:${workspaceId}`;

function readPending(workspaceId: string): Adjustment | null {
  try {
    const stored = localStorage.getItem(pendingStorageKey(workspaceId));
    if (!stored) return null;
    const value = JSON.parse(stored) as Adjustment;
    if (
      typeof value.variant_id === "string" &&
      typeof value.warehouse_id === "string" &&
      typeof value.request_key === "string" &&
      typeof value.quantity_delta === "number" &&
      typeof value.notes === "string"
    )
      return value;
  } catch {
    return null;
  }
  return null;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Не вдалося виконати операцію";
}

function statusLabel(status: string) {
  const labels: Record<string, string> = {
    queued: "У черзі",
    waiting: "Очікує",
    reading: "Перевіряється",
    sending: "Надсилається",
    success: "Підтверджено Prom",
    cancelled: "Вимкнено",
    error: "Помилка",
    unknown: "Результат невідомий",
    paused: "Призупинено",
    active: "Активний",
    fulfilled: "Відвантажено",
    returned: "Повернено",
    expired: "Термін минув",
    reserve: "Резерв",
    release: "Звільнення резерву",
    ship: "Відвантаження",
    import: "Коригування",
    return: "Повернення",
  };
  return labels[status] || status;
}

export function Inventory({ workspace }: { workspace: Workspace }) {
  const canRead = can(workspace, "inventory:read");
  const canWrite = can(workspace, "inventory:write");
  const canManage = can(workspace, "inventory:manage");
  const [tab, setTab] = useState<Tab>("stock");
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [families, setFamilies] = useState<Family[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [variants, setVariants] = useState<Variant[]>([]);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [syncTargets, setSyncTargets] = useState<SyncTarget[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Adjustment | null>(() =>
    readPending(workspace.id),
  );
  const requestSequence = useRef(0);
  const base = workspacePath(workspace.id, "/inventory");

  const reload = useCallback(async () => {
    if (!canRead) {
      setLoading(false);
      return;
    }
    const sequence = ++requestSequence.current;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({
        q: query,
        offset: String(offset),
        limit: String(pageSize),
      });
      if (warehouseId && tab !== "sync") params.set("warehouse_id", warehouseId);
      const [warehousePage, familyPage, cardPage, result] = await Promise.all([
        request<{ items: Warehouse[] }>(base + "/warehouses"),
        request<Page<Family>>(base + "/families?limit=100"),
        request<Page<Card>>(workspacePath(workspace.id, "/products?limit=100")),
        request<Page<Variant | Reservation | LedgerEntry | SyncTarget>>(
          `${base}/${tab === "stock" ? "variants" : tab === "sync" ? "stock-sync" : tab}?${params}`,
        ),
      ]);
      if (sequence !== requestSequence.current) return;
      setWarehouses(warehousePage.items);
      setFamilies(familyPage.items);
      setCards(cardPage.items);
      setTotal(result.total);
      if (tab === "stock") setVariants(result.items as Variant[]);
      if (tab === "sync") setSyncTargets(result.items as SyncTarget[]);
      if (tab === "reservations") setReservations(result.items as Reservation[]);
      if (tab === "ledger") setLedger(result.items as LedgerEntry[]);
    } catch (failure) {
      if (sequence === requestSequence.current)
        setError(errorMessage(failure));
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [base, canRead, offset, query, tab, warehouseId, workspace.id]);

  useEffect(() => {
    void reload();
    return () => {
      requestSequence.current++;
    };
  }, [reload]);

  useEffect(() => {
    setPending(readPending(workspace.id));
    setOffset(0);
    setWarehouseId("");
    setQuery("");
  }, [workspace.id]);

  const variantById = useMemo(
    () => new Map(variants.map((variant) => [variant.id, variant])),
    [variants],
  );

  function open(next: Dialog) {
    setFormError("");
    setDialog(next);
  }

  async function submit(
    event: React.FormEvent<HTMLFormElement>,
    path: string,
    method: "POST" | "PUT" = "POST",
    onSuccess?: () => void,
  ) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFormError("");
    try {
      const payload = Object.fromEntries(new FormData(event.currentTarget));
      await request(path, json(method, payload));
      setDialog(null);
      onSuccess?.();
      await reload();
    } catch (failure) {
      setFormError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function saveAdjustment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || dialog?.type !== "adjust") return;
    if (!warehouseId && !warehouses[0]) {
      setFormError("Спочатку створіть склад для обліку залишків.");
      return;
    }
    const form = new FormData(event.currentTarget);
    const quantity = Number(form.get("quantity_delta"));
    if (!Number.isSafeInteger(quantity) || quantity === 0) {
      setFormError("Вкажіть ненульову цілу зміну залишку");
      return;
    }
    const payload: Adjustment = {
      variant_id: dialog.variant.id,
      warehouse_id: warehouseId || warehouses[0].id,
      quantity_delta: quantity,
      request_key: crypto.randomUUID(),
      notes: String(form.get("notes") || "").trim(),
    };
    if (!payload.notes) {
      setFormError("Вкажіть причину коригування");
      return;
    }
    localStorage.setItem(pendingStorageKey(workspace.id), JSON.stringify(payload));
    setPending(payload);
    setBusy(true);
    try {
      await request(base + "/adjustments", json("POST", payload));
      localStorage.removeItem(pendingStorageKey(workspace.id));
      setPending(null);
      setDialog(null);
      await reload();
    } catch (failure) {
      if (
        failure instanceof ApiError &&
        (failure.status === 0 || failure.status >= 500)
      ) {
        setDialog({ type: "uncertain" });
      } else {
        localStorage.removeItem(pendingStorageKey(workspace.id));
        setPending(null);
        setFormError(errorMessage(failure));
      }
    } finally {
      setBusy(false);
    }
  }

  async function createVariant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const familyId = String(form.get("family_id") || "");
    const payload = {
      card_id: String(form.get("card_id") || ""),
      color: String(form.get("color") || ""),
      size: String(form.get("size") || ""),
    };
    setBusy(true);
    setFormError("");
    try {
      await request(
        `${base}/families/${familyId}/variants`,
        json("POST", payload),
      );
      setDialog(null);
      await reload();
    } catch (failure) {
      setFormError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function createReservation(
    event: FormEvent<HTMLFormElement>,
    variant: Variant,
  ) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const quantity = Number(form.get("quantity"));
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      setFormError("Вкажіть цілу кількість від 1");
      return;
    }
    const targetWarehouse = warehouseId || warehouses[0]?.id;
    if (!targetWarehouse) {
      setFormError("Спочатку створіть склад для резервування.");
      return;
    }
    setBusy(true);
    setFormError("");
    try {
      await request(
        base + "/reservations",
        json("POST", {
          variant_id: variant.id,
          warehouse_id: targetWarehouse,
          order_id: String(form.get("order_id") || ""),
          quantity,
        }),
      );
      setDialog(null);
      await reload();
    } catch (failure) {
      setFormError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function saveSync(event: FormEvent<HTMLFormElement>, variant: Variant) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const enabled = form.get("enabled") === "on";
    const acknowledgeZero = form.get("acknowledge_zero") === "on";
    if (enabled && variant.sellable_available === 0 && !acknowledgeZero) {
      setFormError("Підтвердьте нульовий залишок перед передаванням у Prom.");
      return;
    }
    setBusy(true);
    setFormError("");
    try {
      await request(
        `${base}/variants/${variant.id}/stock-sync/prom`,
        json("PUT", {
          remote_id: String(form.get("remote_id") || ""),
          enabled,
          acknowledge_zero: acknowledgeZero,
        }),
      );
      setDialog(null);
      setTab("sync");
      setOffset(0);
      await reload();
    } catch (failure) {
      setFormError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function replayAdjustment() {
    if (!pending || busy) return;
    setBusy(true);
    setFormError("");
    try {
      await request(base + "/adjustments", json("POST", pending));
      localStorage.removeItem(pendingStorageKey(workspace.id));
      setPending(null);
      setDialog(null);
      await reload();
    } catch (failure) {
      setFormError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function transitionReservation(
    reservation: Reservation,
    action: "fulfill" | "return",
  ) {
    setBusy(true);
    setFormError("");
    try {
      await request(`${base}/reservations/${reservation.id}/${action}`, json("POST"));
      setDialog(null);
      await reload();
    } catch (failure) {
      setFormError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: "stock", label: "Залишки" },
    { id: "sync", label: "Prom.ua залишки" },
    { id: "reservations", label: "Резерви" },
    { id: "ledger", label: "Журнал рухів" },
  ];

  if (!canRead)
    return (
      <section className="panel p-6" role="alert">
        Немає дозволу на перегляд складських залишків.
      </section>
    );

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="section-kicker">ОБЛІК ТОВАРІВ</div>
          <h1 className="page-title mt-2">Склади та залишки</h1>
          {!canWrite && (
            <p className="text-sm text-muted mt-2">Режим перегляду</p>
          )}
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary" onClick={() => open({ type: "warehouse" })}>
              Додати склад
            </button>
            <button className="btn-secondary" onClick={() => open({ type: "family" })}>
              Група товарів
            </button>
            {canWrite && (
              <button className="btn-primary" onClick={() => open({ type: "variant" })}>
                Додати SKU до обліку
              </button>
            )}
          </div>
        )}
      </div>

      {pending && (
        <div id="inventory-pending" className="error-banner flex flex-wrap items-center justify-between gap-3">
          <span>Є непідтверджена складська операція; перевірте її результат перед продовженням.</span>
          <button className="underline font-semibold" onClick={() => open({ type: "uncertain" })}>
            Перевірити операцію
          </button>
        </div>
      )}
      {!pending && <div id="inventory-pending" />}

      <div className="panel overflow-hidden">
        <div className="flex flex-wrap gap-1 border-b border-slate-100 dark:border-slate-800 p-2" role="tablist">
          {tabs.map((item) => (
            <button
              key={item.id}
              role="tab"
              aria-selected={tab === item.id}
              className={`px-3 py-2 rounded-lg text-sm ${tab === item.id ? "bg-brand/10 text-brand font-semibold" : "text-muted"}`}
              onClick={() => {
                setTab(item.id);
                setOffset(0);
                setError("");
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="p-4 flex flex-wrap gap-3 items-center">
          <label className="relative flex-1 min-w-[220px] max-w-lg">
            Пошук
            <input
              className="input w-full mt-1"
              type="search"
              aria-label="Пошук SKU, назви або замовлення"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setOffset(0);
              }}
              placeholder="SKU, товар або замовлення"
            />
          </label>
          {tab !== "sync" && (
            <label>
              Склад
              <select
                className="input mt-1 min-w-44"
                aria-label="Склад"
                value={warehouseId}
                onChange={(event) => {
                  setWarehouseId(event.target.value);
                  setOffset(0);
                }}
              >
                <option value="">Усі склади</option>
                {warehouses.map((item) => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              </select>
            </label>
          )}
        </div>
        {error && (
          <div className="error-banner mx-4 mb-4" role="alert">
            {error}{" "}
            <button className="underline ml-2" onClick={() => void reload()}>Повторити</button>
          </div>
        )}
        <div id="inventory-results" className="overflow-x-auto">
          {loading ? (
            <div className="p-8 text-sm text-muted" role="status">Завантаження складських даних…</div>
          ) : tab === "stock" ? (
            <table className="data-table w-full min-w-[760px]">
              <thead>
                <tr>
                  <th>SKU / товар</th>
                  <th>Група / варіант</th>
                  <th>Доступно</th>
                  <th>Резерв</th>
                  <th>Усього</th>
                  <th>Дії</th>
                </tr>
              </thead>
              <tbody>
                {variants.map((variant) => (
                  <tr key={variant.id} data-inventory-sku={variant.sku}>
                    <td>
                      <strong>{variant.sku}</strong>
                      <span className="block text-xs text-muted">{variant.title}</span>
                    </td>
                    <td>
                      {variant.family_name}
                      <span className="block text-xs text-muted">
                        {[variant.color, variant.size].filter(Boolean).join(" · ")}
                      </span>
                    </td>
                    <td>Для продажу: {variant.sellable_available}</td>
                    <td>{variant.total_reserved}</td>
                    <td>{variant.total_on_hand}</td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        {canWrite && (
                          <button className="btn-secondary text-xs" onClick={() => open({ type: "adjust", variant })}>
                            Коригувати
                          </button>
                        )}
                        <button className="btn-secondary text-xs" onClick={() => open({ type: "details", variant })}>
                          Деталі
                        </button>
                        {canManage && (
                          <button className="btn-secondary text-xs" onClick={() => open({ type: "sync", variant })}>
                            Prom.ua
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : tab === "sync" ? (
            <table className="data-table w-full min-w-[680px]">
              <thead><tr><th>SKU / товар</th><th>ID Prom</th><th>Стан</th><th>Підтверджений залишок</th><th /></tr></thead>
              <tbody>
                {syncTargets.map((target) => {
                  const variant = variantById.get(target.variant_id);
                  return (
                    <tr key={target.id}>
                      <td><strong>{target.sku}</strong><span className="block text-xs text-muted">{target.title}</span></td>
                      <td>{target.remote_id}</td>
                      <td>{target.enabled ? statusLabel(target.status) : "Вимкнено"}</td>
                      <td>{target.acknowledged_quantity ?? "—"}</td>
                      <td>{variant && canManage && <button className="btn-secondary text-xs" onClick={() => open({ type: "sync", variant, target })}>Налаштувати</button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : tab === "reservations" ? (
            <table className="data-table w-full min-w-[720px]">
              <thead><tr><th>SKU / товар</th><th>Замовлення</th><th>Склад</th><th>Кількість</th><th>Стан</th><th>Дії</th></tr></thead>
              <tbody>
                {reservations.map((reservation) => (
                  <tr key={reservation.id}>
                    <td><strong>{reservation.sku}</strong><span className="block text-xs text-muted">{reservation.title}</span></td>
                    <td>{reservation.order_id}</td>
                    <td>{reservation.warehouse_name}</td>
                    <td>{reservation.quantity}</td>
                    <td>{statusLabel(reservation.status)}</td>
                    <td className="flex gap-2">
                      {canWrite && reservation.status === "active" && (
                        <>
                          <button className="btn-secondary text-xs" onClick={() => open({ type: "fulfill", reservation })}>Відвантажити</button>
                        </>
                      )}
                      {canWrite && reservation.status === "fulfilled" && (
                        <button className="btn-secondary text-xs" onClick={() => open({ type: "return", reservation })}>Повернути на склад</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table className="data-table w-full min-w-[680px]">
              <thead><tr><th>Час</th><th>SKU / товар</th><th>Склад</th><th>Подія</th><th>Зміна доступного</th><th>Примітка</th></tr></thead>
              <tbody>
                {ledger.map((entry) => (
                  <tr key={entry.id}>
                    <td>{new Date(entry.created_at || "").toLocaleString("uk-UA")}</td>
                    <td><strong>{entry.sku}</strong><span className="block text-xs text-muted">{entry.title}</span></td>
                    <td>{entry.warehouse_name}</td>
                    <td>{statusLabel(entry.change_type)}</td>
                    <td>{entry.available_delta > 0 ? "+" : ""}{entry.available_delta}</td>
                    <td>{entry.notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!loading && total === 0 && (
            <p className="p-8 text-sm text-muted">Нічого не знайдено</p>
          )}
        </div>
        <div className="flex items-center justify-between gap-3 p-4 border-t border-slate-100 dark:border-slate-800 text-sm">
          <span id="inventory-page-summary" className="text-muted">
            {total ? `${offset + 1}–${Math.min(offset + pageSize, total)} із ${total}` : "0 записів"}
          </span>
          <div className="flex gap-2">
            <button className="btn-secondary" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - pageSize))}>Назад</button>
            <button className="btn-secondary" aria-label="Далі" disabled={offset + pageSize >= total || loading} onClick={() => setOffset(offset + pageSize)}>Далі</button>
          </div>
        </div>
      </div>

      {dialog && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
          <section
            className="panel w-full max-w-lg p-6 max-h-[90vh] overflow-y-auto"
            role="dialog"
            aria-modal="true"
            aria-labelledby="inventory-dialog-title"
          >
            <h2 id="inventory-dialog-title" className="text-lg font-semibold mb-5">
              {dialog.type === "warehouse" ? "Новий склад"
                : dialog.type === "family" ? "Нова група товарів"
                  : dialog.type === "variant" ? "Додати SKU до обліку"
                    : dialog.type === "adjust" ? "Коригування залишку"
                      : dialog.type === "details" ? "Залишки за складами"
                        : dialog.type === "reserve" ? "Новий резерв"
                          : dialog.type === "fulfill" ? "Підтвердити відвантаження"
                            : dialog.type === "return" ? "Повернути на склад"
                              : dialog.type === "sync" ? "Prom.ua · синхронізація залишку"
                                : "Перевірка складської операції"}
            </h2>
            {dialog.type === "warehouse" && (
              <form onSubmit={(event) => void submit(event, base + "/warehouses")}>
                <label className="field-label block mb-4">Назва складу<input required maxLength={100} name="name" className="input w-full mt-1" /></label>
                <label className="field-label block mb-5">Розташування<input maxLength={255} name="location" className="input w-full mt-1" /></label>
                <DialogActions busy={busy} onCancel={() => setDialog(null)} submitLabel="Створити склад" />
              </form>
            )}
            {dialog.type === "family" && (
              <form onSubmit={(event) => void submit(event, base + "/families")}>
                <label className="field-label block mb-5">Назва групи<input required maxLength={255} name="base_name" className="input w-full mt-1" /></label>
                <DialogActions busy={busy} onCancel={() => setDialog(null)} submitLabel="Створити групу" />
              </form>
            )}
            {dialog.type === "variant" && (
              <form onSubmit={(event) => void createVariant(event)}>
                <label className="field-label block mb-4">Група товарів
                  <select required name="family_id" aria-label="Група товарів" className="input w-full mt-1">
                    <option value="">Оберіть групу</option>
                    {families.map((family) => <option key={family.id} value={family.id}>{family.base_name}</option>)}
                  </select>
                </label>
                <label className="field-label block mb-4">Картка каталогу
                  <select required name="card_id" aria-label="Картка каталогу" className="input w-full mt-1">
                    <option value="">Оберіть SKU</option>
                    {cards.map((card) => <option key={card.id} value={card.id}>{card.sku} · {card.title}</option>)}
                  </select>
                </label>
                <label className="field-label block mb-4">Колір<input maxLength={50} name="color" className="input w-full mt-1" /></label>
                <label className="field-label block mb-5">Розмір<input maxLength={50} name="size" className="input w-full mt-1" /></label>
                <DialogActions busy={busy} onCancel={() => setDialog(null)} submitLabel="Додати варіант" />
              </form>
            )}
            {dialog.type === "adjust" && (
              <form onSubmit={(event) => void saveAdjustment(event)}>
                <p className="text-sm text-muted mb-4">{dialog.variant.sku} · {dialog.variant.title}</p>
                <label className="field-label block mb-4">Зміна кількості (+ надходження, − списання)
                  <input required type="number" step="1" name="quantity_delta" aria-label="Зміна кількості (+ надходження, − списання)" className="input w-full mt-1" />
                </label>
                <label className="field-label block mb-5">Причина коригування
                  <input required maxLength={1000} name="notes" aria-label="Причина коригування" className="input w-full mt-1" />
                </label>
                <DialogActions busy={busy} onCancel={() => setDialog(null)} submitLabel="Зберегти коригування" />
              </form>
            )}
            {dialog.type === "details" && (
              <div>
                <p className="text-sm text-muted mb-4">{dialog.variant.sku} · {dialog.variant.title}</p>
                <p>Доступно для продажу: {dialog.variant.sellable_available}</p>
                <p>У резерві: {dialog.variant.total_reserved}</p>
                <p>Фізичний залишок: {dialog.variant.total_on_hand}</p>
                {canWrite && <button className="btn-primary mt-5" onClick={() => open({ type: "reserve", variant: dialog.variant })}>Резервувати</button>}
                <button className="btn-secondary ml-2 mt-5" onClick={() => setDialog(null)}>Закрити</button>
              </div>
            )}
            {dialog.type === "reserve" && (
              <form onSubmit={(event) => void createReservation(event, dialog.variant)}>
                <label className="field-label block mb-4">Номер замовлення<input required maxLength={100} name="order_id" aria-label="Номер замовлення" className="input w-full mt-1" /></label>
                <label className="field-label block mb-5">Кількість<input required type="number" min="1" step="1" name="quantity" aria-label="Кількість" className="input w-full mt-1" /></label>
                <DialogActions busy={busy} onCancel={() => setDialog(null)} submitLabel="Створити резерв" />
              </form>
            )}
            {(dialog.type === "fulfill" || dialog.type === "return") && (
              <div>
                <p className="text-sm text-muted mb-5">{dialog.reservation.sku} · {dialog.reservation.order_id}</p>
                {dialog.type === "fulfill" ? (
                  <button className="btn-primary" disabled={busy} onClick={() => void transitionReservation(dialog.reservation, "fulfill")}>Підтвердити відвантаження</button>
                ) : (
                  <button className="btn-primary" disabled={busy} onClick={() => void transitionReservation(dialog.reservation, "return")}>Повернути на склад</button>
                )}
                <button className="btn-secondary ml-2" onClick={() => setDialog(null)}>Скасувати</button>
              </div>
            )}
            {dialog.type === "sync" && (
              <form onSubmit={(event) => void saveSync(event, dialog.variant)}>
                <label className="field-label block mb-4">ID товару в Prom
                  <input required inputMode="numeric" pattern="[1-9][0-9]{0,18}" defaultValue={dialog.target?.remote_id || ""} name="remote_id" aria-label="ID товару в Prom" className="input w-full mt-1" />
                </label>
                <label className="flex items-start gap-2 mb-4">
                  <input type="checkbox" name="enabled" defaultChecked={dialog.target?.enabled ?? false} aria-label="Автоматично передавати залишок у Prom.ua" />
                  <span>Автоматично передавати залишок у Prom.ua</span>
                </label>
                <label className="flex items-start gap-2 mb-5">
                  <input type="checkbox" name="acknowledge_zero" aria-label="Підтверджую нульовий залишок і статус «немає в наявності» у Prom" />
                  <span>Підтверджую нульовий залишок і статус «немає в наявності» у Prom</span>
                </label>
                <DialogActions busy={busy} onCancel={() => setDialog(null)} submitLabel="Зберегти синхронізацію" />
              </form>
            )}
            {dialog.type === "uncertain" && (
              <div>
                <p className="text-sm text-muted mb-5">
                  Сервер міг застосувати зміну. Повторна перевірка використовує той самий ключ операції й не дублює залишок.
                </p>
                <button className="btn-primary" disabled={busy || !pending} onClick={() => void replayAdjustment()}>
                  Перевірити та повторити
                </button>
                <button className="btn-secondary ml-2" onClick={() => setDialog(null)}>Закрити</button>
              </div>
            )}
            {formError && <p id="inv-form-error" role="alert" className="error-banner mt-4">{formError}</p>}
          </section>
        </div>
      )}
    </section>
  );
}

function DialogActions({
  busy,
  onCancel,
  submitLabel,
}: {
  busy: boolean;
  onCancel: () => void;
  submitLabel: string;
}) {
  return (
    <div className="flex justify-end gap-2">
      <button type="button" className="btn-secondary" onClick={onCancel}>Скасувати</button>
      <button type="submit" className="btn-primary" disabled={busy}>{submitLabel}</button>
    </div>
  );
}
