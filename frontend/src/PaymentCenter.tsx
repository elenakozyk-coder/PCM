import { useCallback, useEffect, useState } from "react";
import { CreditCard, ExternalLink, RefreshCw, ShieldCheck } from "lucide-react";
import toast from "react-hot-toast";
import { Modal, Spinner } from "./components";
import { Notice, showError } from "./notices";
import { json, request, workspacePath } from "./api";
import {
  checkoutUrl,
  createCheckout,
  forgetCheckout,
  getPayments,
  money,
  refreshOrder,
  type Contract,
  type Offer,
  type Payments,
} from "./billingApi";
import type { Workspace } from "./types";

const stateLabel = (state: string) =>
  ({
    dispatching: "Створення оплати виконується",
    uncertain: "Відповідь банку втрачено; потрібна звірка",
    open: "Очікує оплати",
    paid: "Оплату підтверджено",
    expired: "Термін оплати минув",
    failed: "Оплату не завершено",
    review_required: "Потрібна перевірка підтримкою",
    cancelled: "Скасовано",
  })[state] || state;

export function PaymentCenter({
  workspace,
  onChange,
}: {
  workspace: Workspace;
  onChange: () => void;
}) {
  const [data, setData] = useState<Payments | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{
    offer: Offer;
    quantity: number;
  } | null>(null);
  const [cancel, setCancel] = useState<Contract | null>(null);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [returned, setReturned] = useState<OrderReturn | null>(() => {
    const id = new URLSearchParams(location.search).get("checkout");
    return id && /^[a-f0-9]{32}$/.test(id) ? { id } : null;
  });
  const load = useCallback(async () => {
    try {
      setData(await getPayments(workspace.id));
      setError("");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, [workspace.id]);
  useEffect(() => {
    void load();
  }, [load]);
  // Returning from Monobank is informational. Only server-verified provider data grants access.
  useEffect(() => {
    if (!returned) return;
    let active = true;
    let attempts = 0;
    const poll = async () => {
      try {
        const current = await getPayments(workspace.id);
        if (!active) return;
        setData(current);
        const order = current.orders.find((row) => row.id === returned.id);
        if (order?.status === "paid") {
          forgetCheckout(workspace.id, order.sku, order.quantity);
          toast.success("Оплату підтверджено сервером");
          setReturned(null);
          onChange();
          history.replaceState(null, "", location.pathname + location.hash);
        } else if (++attempts >= 10) {
          setReturned(null);
        }
      } catch {
        if (++attempts >= 10) setReturned(null);
      }
    };
    const timer = window.setInterval(() => void poll(), 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [workspace.id, returned, onChange]);
  async function act(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
      await load();
      onChange();
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }
  const activePlan = data?.contracts.some(
    (row) =>
      row.sku.startsWith("plan_") &&
      (!["cancelled", "expired"].includes(row.status) ||
        (!!row.paid_until && new Date(row.paid_until).getTime() > Date.now())),
  );
  return (
    <section className="mt-7 space-y-5" aria-label="Оплата Monobank">
      <div className="panel p-6 flex flex-wrap gap-4 justify-between items-center">
        <div>
          <h2 className="font-semibold flex items-center gap-2">
            <CreditCard size={20} className="text-brand" /> Оплата та підписки
          </h2>
          <p className="text-sm text-muted mt-2">
            {data && !data.enabled
              ? "Локальний бета-режим. Платежі вимкнено"
              : data?.paid_access
                ? "Оплачений доступ активний"
                : "Для роботи з каталогом оплатіть основний тариф"}{" "}
            ·{" "}
            {data
              ? data.test_mode
                ? "Тестовий режим Monobank"
                : "Реальні платежі"
              : "Перевіряємо підключення"}
          </p>
          <p className="text-xs text-muted mt-2">
            Каталог: {workspace.product_count.toLocaleString("uk-UA")} SKU ·{" "}
            {workspace.name}
          </p>
        </div>
        <button
          className="btn-secondary"
          disabled={busy}
          onClick={() => void load()}
        >
          <RefreshCw size={16} /> Оновити статус
        </button>
      </div>
      {error && <Notice severity="warning">{error}</Notice>}
      {!data && !error && <Spinner />}
      {data && (
        <>
          {!data.ready && (
            <Notice severity="warning">
              Платіжний сервіс ще не налаштовано адміністратором. Оплата
              недоступна.
            </Notice>
          )}
          {!data.recurring_enabled && (
            <Notice severity="info">
              Щомісячні платежі ще не активовано адміністратором у Monobank.
              Тарифи та місця поки не продаються.
            </Notice>
          )}
          {returned && (
            <Notice severity="info">
              Очікуємо підтвердження оплати. Якщо ви закрили Checkout без
              оплати, продовжіть його з історії замовлень.
            </Notice>
          )}
          {activePlan && (
            <Notice severity="info">
              Чинний тариф поновлюється щомісяця. Щоб обрати інший, вимкніть
              автопоновлення та дочекайтеся кінця оплаченого періоду. Доповнення
              мають окремі платежі.
            </Notice>
          )}
          <div className="grid md:grid-cols-3 gap-4">
            {data.catalogue.map((offer) => {
              const quantity = quantities[offer.sku] || 1;
              const isSeat = offer.sku.startsWith("seat_");
              const blocked =
                !data.ready ||
                !offer.unit_amount ||
                (!!offer.interval && !data.recurring_enabled) ||
                (offer.sku.startsWith("plan_")
                  ? activePlan
                  : !data.paid_access);
              return (
                <article
                  key={offer.sku}
                  aria-label={offer.label}
                  className={`panel p-5 ${offer.sku === "plan_STANDARD" ? "border-emerald-500" : ""}`}
                >
                  <h3 className="font-semibold">
                    {offer.label}
                    {offer.sku === "plan_STANDARD" && (
                      <span className="status status-green ml-2">
                        Популярний
                      </span>
                    )}
                  </h3>
                  {offer.details && (
                    <p className="text-xs text-muted leading-6 mt-3">
                      {offer.details}
                    </p>
                  )}
                  <p className="text-2xl font-semibold mt-3">
                    {offer.unit_amount
                      ? money(offer.unit_amount * quantity, offer.currency)
                      : "Ціну не встановлено"}
                  </p>
                  <p className="text-xs text-muted mt-2">
                    {offer.interval
                      ? "Щомісяця, з автоматичним поновленням"
                      : "Разовий пакет; квитки не згорають наприкінці місяця"}
                  </p>
                  {isSeat && (
                    <label className="field-label mt-3">
                      Кількість місць
                      <input
                        aria-label={`Кількість ${offer.label}`}
                        className="input"
                        type="number"
                        min={1}
                        max={100}
                        value={quantity}
                        onChange={(event) =>
                          setQuantities({
                            ...quantities,
                            [offer.sku]: Math.max(
                              1,
                              Math.min(100, Number(event.target.value) || 1),
                            ),
                          })
                        }
                        disabled={busy}
                      />
                    </label>
                  )}
                  <button
                    className="btn-primary w-full mt-4"
                    disabled={busy || !!blocked}
                    onClick={() => setPending({ offer, quantity })}
                  >
                    <ExternalLink size={15} /> Перейти до оплати
                  </button>
                </article>
              );
            })}
          </div>
          <div className="panel p-5">
            <h3 className="font-semibold">Підписки</h3>
            {!data.contracts.length && (
              <p className="text-sm text-muted mt-3">Ще немає підписок</p>
            )}
            {data.contracts.map((row) => (
              <div
                key={row.id}
                className="border-t border-slate-200 dark:border-slate-800 mt-3 pt-3 flex flex-wrap justify-between gap-3 items-center"
              >
                <div>
                  <strong className="text-sm">
                    {row.sku} × {row.quantity}
                  </strong>
                  <p className="text-xs text-muted mt-1">
                    {row.status} ·{" "}
                    {row.paid_until
                      ? `Оплачено до ${new Date(row.paid_until).toLocaleString("uk-UA")}`
                      : "Оплату ще не підтверджено"}
                    {row.cancel_at_period_end
                      ? " · Автопоновлення вимкнено"
                      : ""}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {!row.cancel_at_period_end &&
                    !["cancelled", "expired"].includes(row.status) && (
                      <button
                        className="btn-secondary"
                        disabled={busy}
                        onClick={() => setCancel(row)}
                      >
                        Вимкнути автопоновлення
                      </button>
                    )}
                </div>
              </div>
            ))}
          </div>
          <div className="panel p-5">
            <h3 className="font-semibold">Замовлення</h3>
            {!data.orders.length && (
              <p className="text-sm text-muted mt-3">Замовлень ще немає</p>
            )}
            {data.orders.map((row) => (
              <div
                key={row.id}
                className="border-t border-slate-200 dark:border-slate-800 mt-3 pt-3 flex flex-wrap justify-between gap-3 items-center"
              >
                <div>
                  <strong className="text-sm">
                    {row.sku} × {row.quantity} ·{" "}
                    {money(row.amount_minor, row.currency)}
                  </strong>
                  <p className="text-xs text-muted mt-1">
                    {stateLabel(row.status)}
                  </p>
                  {row.message && (
                    <p className="text-xs text-amber-700 dark:text-amber-300 mt-2 max-w-xl">
                      {row.message}
                    </p>
                  )}
                </div>
                {row.status !== "paid" && (
                  <div className="flex flex-wrap gap-2">
                    {row.checkout_url && (
                      <a
                        className="btn-secondary"
                        href={checkoutUrl(row.checkout_url)}
                        rel="noreferrer"
                      >
                        Продовжити оплату
                      </a>
                    )}

                    <button
                      className="btn-secondary"
                      disabled={busy || row.status === "expired"}
                      onClick={() =>
                        void act(async () => {
                          const result = await refreshOrder(
                            workspace.id,
                            row.id,
                          );
                          if (
                            ["expired", "paid", "failed", "cancelled"].includes(
                              result.status,
                            )
                          )
                            forgetCheckout(workspace.id, row.sku, row.quantity);
                          toast(stateLabel(result.status));
                        })
                      }
                    >
                      Звірити зі Monobank
                    </button>
                    {row.status === "open" && (
                      <button
                        className="btn-secondary"
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            const result = await request<{ status: string }>(
                              workspacePath(
                                workspace.id,
                                `/billing/orders/${row.id}/abandon`,
                              ),
                              json("POST"),
                            );
                            if (result.status === "cancelled")
                              forgetCheckout(
                                workspace.id,
                                row.sku,
                                row.quantity,
                              );
                            toast(stateLabel(result.status));
                          })
                        }
                      >
                        Скасувати неоплачене замовлення
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
          <p className="text-xs text-muted flex gap-2 items-start">
            <ShieldCheck size={16} className="shrink-0" /> Карткові дані
            вводяться на сторінці Monobank. MCP ще не продається. Повернення
            коштів оформлює підтримка; автоматичного повернення спожитих квитків
            немає.
          </p>
        </>
      )}
      {pending && (
        <Modal
          title="Підтвердьте перехід до Monobank"
          busy={busy}
          onClose={() => setPending(null)}
        >
          <p className="text-sm leading-7">
            {pending.offer.label} × {pending.quantity}:{" "}
            <strong>
              {money(
                (pending.offer.unit_amount || 0) * pending.quantity,
                pending.offer.currency,
              )}
            </strong>
            {pending.offer.interval
              ? " щомісяця, доки не вимкнете автопоновлення."
              : ". Разова оплата."}
          </p>
          <p className="text-xs text-muted mt-3">
            Ліміти зміняться після перевірки оплати сервером. Для тарифів зміна
            плану доступна після завершення чинної підписки.
          </p>
          <div className="flex justify-end gap-2 mt-5">
            <button
              className="btn-secondary"
              disabled={busy}
              onClick={() => setPending(null)}
            >
              Скасувати
            </button>
            <button
              className="btn-primary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const order = await createCheckout(
                    workspace.id,
                    pending.offer,
                    pending.quantity,
                  );
                  if (
                    ["paid", "expired", "failed", "cancelled"].includes(
                      order.status,
                    )
                  )
                    forgetCheckout(workspace.id, order.sku, order.quantity);
                  if (order.checkout_url)
                    location.assign(checkoutUrl(order.checkout_url));
                  else toast(stateLabel(order.status));
                  setPending(null);
                })
              }
            >
              {busy && <Spinner />} Відкрити Monobank Checkout
            </button>
          </div>
        </Modal>
      )}
      {cancel && (
        <Modal
          title="Вимкнути автопоновлення?"
          busy={busy}
          onClose={() => setCancel(null)}
        >
          <p className="text-sm leading-7">
            {cancel.sku} × {cancel.quantity}. Доступ залишиться до кінця
            оплаченого періоду. Скасування основного тарифу не скасовує окремі
            підписки на місця.
          </p>
          <div className="flex gap-2 justify-end mt-5">
            <button
              className="btn-secondary"
              disabled={busy}
              onClick={() => setCancel(null)}
            >
              Залишити підписку
            </button>
            <button
              className="btn-primary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const result = await request<{ message: string }>(
                    workspacePath(
                      workspace.id,
                      `/billing/contracts/${encodeURIComponent(cancel.id)}/cancel`,
                    ),
                    json("POST"),
                  );
                  toast.success(result.message);
                  setCancel(null);
                })
              }
            >
              {busy && <Spinner />} Підтвердити скасування
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
type OrderReturn = { id: string };
