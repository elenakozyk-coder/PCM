import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { json, request, workspacePath } from "./api";
import { Modal, Spinner } from "./components";
import type { Card, Workspace } from "./types";

type Trashed = Card & { deleted_at: string; expires_at: string };
type Audit = {
  id: string;
  entity_type: string;
  entity_id: string;
  actor_label: string;
  action: string;
  source: string;
  created_at: string;
  changes: Record<string, { before?: unknown; after?: unknown }>;
};
const actions: Record<string, string> = {
  create: "Створення",
  update: "Зміна",
  trash: "Переміщення до кошика",
  restore: "Відновлення",
  purge: "Остаточне очищення",
  invitation_created: "Запрошення",
  invitation_revoked: "Скасування запрошення",
  member_joined: "Вступ до команди",
  role_changed: "Зміна ролі",
  member_removed: "Видалення учасника",
  seats_requested: "Заявка на місця",
  seats_activated: "Активація місць",
};

export function ProductHistory({
  workspace,
  onClose,
  onChanged,
}: {
  workspace: Workspace;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [tab, setTab] = useState<"trash" | "audit-logs">("trash");
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [data, setData] = useState<{
    items: (Trashed | Audit)[];
    total: number;
  } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const scope = workspacePath(workspace.id);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setData(null);
    request<{ items: (Trashed | Audit)[]; total: number }>(
      `${scope}/${tab}?offset=${offset}&limit=20`,
      { signal: controller.signal },
    )
      .then((next) => {
        if (!controller.signal.aborted) setData(next);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [scope, tab, offset, reload]);
  async function restore(card: Trashed) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await request(
        `${scope}/trash/${card.id}/restore`,
        json("POST", { version: card.version }),
      );
      toast.success("Товар відновлено як чернетку");
      setReload((value) => value + 1);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal title="Кошик та аудит" wide busy={busy} onClose={onClose}>
      <div
        className="flex gap-2 mb-5"
        role="tablist"
        aria-label="Історія каталогу"
      >
        {(["trash", "audit-logs"] as const).map((key) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            disabled={busy}
            className={tab === key ? "btn-primary" : "btn-secondary"}
            onClick={() => {
              setTab(key);
              setOffset(0);
            }}
          >
            {key === "trash" ? "Кошик" : "Аудит змін"}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted mb-4">
        {tab === "trash"
          ? "Товари зберігаються 30 днів. Відновлення потребує вільного місця SKU. Артикул у кошику зарезервований за товаром."
          : "Хто, що й коли змінив. Записи зберігаються разом зі змінами товарів і доступні лише для читання."}
      </p>
      {error && (
        <p role="alert" className="error-banner mb-4">
          {error}{" "}
          <button
            className="underline"
            disabled={busy}
            onClick={() => setReload((value) => value + 1)}
          >
            Оновити список
          </button>
        </p>
      )}
      {loading && (
        <div className="flex gap-2 py-5 text-sm">
          <Spinner /> Завантаження…
        </div>
      )}
      {data && (
        <>
          {!data.items.length && (
            <p className="text-sm text-muted py-8">
              {tab === "trash" ? "Кошик порожній" : "Змін ще немає"}
            </p>
          )}
          {tab === "trash" ? (
            <div className="overflow-x-auto">
              <table
                className="data-table text-xs"
                aria-label="Товари в кошику"
              >
                <thead>
                  <tr>
                    <th>Товар / SKU</th>
                    <th>Зберігається до</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {(data.items as Trashed[]).map((card) => (
                    <tr key={card.id}>
                      <td>
                        <strong>{card.title}</strong>
                        <span className="block text-muted">{card.sku}</span>
                      </td>
                      <td>
                        {new Date(card.expires_at).toLocaleString("uk-UA")}
                      </td>
                      <td>
                        <button
                          className="btn-secondary text-xs"
                          aria-label={`Відновити ${card.sku}`}
                          disabled={
                            busy ||
                            new Date(card.expires_at).getTime() <= Date.now()
                          }
                          onClick={() => void restore(card)}
                        >
                          Відновити
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="space-y-3">
              {(data.items as Audit[]).map((entry) => (
                <details
                  key={entry.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 text-xs"
                >
                  <summary className="cursor-pointer">
                    <strong>{actions[entry.action] || entry.action}</strong> ·{" "}
                    {entry.actor_label}
                    <span className="block text-muted mt-1">
                      {new Date(entry.created_at).toLocaleString("uk-UA")} ·{" "}
                      {entry.entity_type} · {entry.entity_id}
                    </span>
                  </summary>
                  <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-all bg-slate-50 dark:bg-slate-900 rounded-lg p-3">
                    {JSON.stringify(entry.changes, null, 2)}
                  </pre>
                </details>
              ))}
            </div>
          )}
          <div className="flex justify-between items-center text-xs mt-5">
            <span>
              {data.total ? offset + 1 : 0}–
              {Math.min(offset + data.items.length, data.total)} із {data.total}
            </span>
            <div className="flex gap-2">
              <button
                className="btn-secondary"
                disabled={busy || loading || !offset}
                onClick={() => setOffset((value) => Math.max(0, value - 20))}
              >
                Назад
              </button>
              <button
                className="btn-secondary"
                disabled={busy || loading || offset + 20 >= data.total}
                onClick={() => setOffset((value) => value + 20)}
              >
                Далі
              </button>
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}
