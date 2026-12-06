import { useState } from "react";
import { Sparkles } from "lucide-react";
import toast from "react-hot-toast";
import { getTickets, type Tickets } from "./editorApi";
import { json, request, workspacePath } from "./api";
import { Spinner } from "./components";
import { Notice, showError } from "./notices";
import type { Workspace } from "./types";

export function TicketSettings({ workspace }: { workspace: Workspace }) {
  const [data, setData] = useState<Tickets | null>(null);
  const [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true);
    try {
      setData(await getTickets(workspace.id));
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }
  async function order(quantity: number) {
    setBusy(true);
    try {
      const result = await request<{ message: string }>(
        workspacePath(workspace.id, "/ai/ticket-pack-requests"),
        json("POST", { quantity, request_key: crypto.randomUUID() }),
      );
      toast(result.message, { duration: 7000 });
      setData(await getTickets(workspace.id));
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel p-6 mb-6">
      <div className="flex flex-wrap gap-4 justify-between items-center">
        <div>
          <h2 className="font-semibold flex items-center gap-2">
            <Sparkles size={18} className="text-brand" /> AI-квитки
          </h2>
          <p className="text-xs text-muted mt-2">
            Баланс спільний для команди. Ручне редагування завжди безкоштовне.
          </p>
        </div>
        <button
          className="btn-secondary"
          disabled={busy}
          onClick={() => void load()}
        >
          {busy && <Spinner />}
          {data ? "Оновити баланс" : "Переглянути баланс"}
        </button>
      </div>
      {data && (
        <div className="mt-5 space-y-4">
          <div className="grid sm:grid-cols-3 gap-3">
            {[
              ["Доступно", data.remaining],
              [
                "Використано за місяць",
                `${data.monthly_used} / ${data.monthly_limit ?? "—"}`,
              ],
              ["У резерві", data.monthly_reserved + data.pack_reserved],
            ].map(([label, value]) => (
              <div
                key={label}
                className="rounded-xl bg-slate-50 dark:bg-slate-900 p-4"
              >
                <p className="text-xs text-muted">{label}</p>
                <p className="text-2xl font-semibold mt-2">{value}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted">
            Оновлення місячного балансу:{" "}
            {new Date(data.renew_at).toLocaleDateString("uk-UA", {
              timeZone: "UTC",
            })}{" "}
            (UTC). Пакетних квитків: {data.pack_remaining}.
          </p>
          {!data.ready && <Notice severity="info">{data.message}</Notice>}
          {data.remaining === 0 && (
            <Notice severity="warning">
              AI-квитки вичерпано. Картки можна заповнювати вручну.
            </Notice>
          )}
          {data.billing_enabled && data.can_order ? (
            <a href="#billing" className="btn-primary">
              Придбати AI-квитки через Monobank
            </a>
          ) : data.can_order ? (
            <>
              <h3 className="text-sm font-semibold">Додаткові пакети</h3>
              <Notice severity="info">
                Оплату підключимо у фазі 5. Зараз можна залишити заявку; баланс
                не зміниться.
              </Notice>
              <div className="flex flex-wrap gap-2">
                {data.packs.map((quantity) => (
                  <button
                    key={quantity}
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => void order(quantity)}
                  >
                    Заявка на {quantity} квитків
                  </button>
                ))}
              </div>
              {!!data.orders.length && (
                <ul className="text-xs text-muted space-y-2">
                  {data.orders.map((item) => (
                    <li key={item.id}>
                      {item.quantity} квитків ·{" "}
                      {item.status === "fulfilled"
                        ? "Зараховано після оплати"
                        : "Очікує підключення оплати"}
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <p className="text-xs text-muted">
              Додаткові пакети замовляє Boss зареєстрованого простору.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
