import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Users } from "lucide-react";
import toast from "react-hot-toast";
import { json, request, workspacePath } from "./api";
import { Spinner } from "./components";
import { roleLabel } from "./permissions";
import { ROLE_ORDER, usePermissions } from "./usePermissions";
import { AccountMailPreview } from "./AccountMailPreview";
import type { User, Workspace } from "./types";

type Role = "owner" | "admin" | "manager" | "content_editor" | "packer" | "viewer" | "boss" | "worker";
type Member = {
  id: string;
  user_id: string;
  name: string;
  email: string | null;
  role: Role;
  is_active: boolean;
};
type PendingInvite = { id: string; email: string; role: Role; expires_at: string; link?: string };
type Team = {
  role: Member["role"];
  limits: Partial<Record<Member["role"], number>>;
  used: Partial<Record<Member["role"], number>>;
  pending: Record<Role, number>;
  role_used?: Partial<Record<Role, number>>;
  role_pending?: Partial<Record<Role, number>>;
  ai_tickets_monthly: number | null;
  billing_enabled?: boolean;
  extra_seats: Record<Role, number>;
  members: Member[];
  invitations: PendingInvite[];
  seat_requests: { id: string; role: Role; quantity: number; status: string }[];
};

export function TeamSettings({
  workspace,
  user,
  onChange,
}: {
  workspace: Workspace;
  user: User;
  onChange: () => void;
}) {
  const [data, setData] = useState<Team | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [token, setToken] = useState("");
  const [invitation, setInvitation] = useState("");
  const [emailPreview, setEmailPreview] = useState<PendingInvite>();
  const [seatRole, setSeatRole] = useState<Role>("manager");
  const [quantity, setQuantity] = useState(1);
  const orderKey = useRef(crypto.randomUUID());
  const scope = workspacePath(workspace.id, "/team");
  const permissions = usePermissions(workspace);
  const canManageTeam = permissions.canManageTeam && !user.is_guest;
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const next = await request<Team>(scope, { signal });
      if (
        !next ||
        !next.used ||
        !next.limits ||
        !next.pending ||
        !Array.isArray(next.members) ||
        !Array.isArray(next.invitations) ||
        !Array.isArray(next.seat_requests) ||
        !["owner", "admin", "manager", "content_editor", "packer", "viewer", "boss", "worker"].includes(next.role)
      )
        throw new Error("Не вдалося прочитати дані команди");
      if (!signal?.aborted) {
        setData(next);
        setError("");
      }
    },
    [scope],
  );
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setInvitation("");
    void load(controller.signal).catch((e) => {
      if (!controller.signal.aborted) setError(e.message);
    });
    return () => controller.abort();
  }, [load]);
  async function act(operation: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
      await load();
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function invite(event: FormEvent) {
    event.preventDefault();
    if (role === "owner" && !window.confirm("Після прийняття запрошення право власності перейде новому учаснику. Ваша роль зміниться на адміністратора.")) return;
    void act(async () => {
      const result = await request<{ token?: string; delivery: "email" | "manual" }>(
        scope + "/invitations",
        json("POST", { email, role }),
      );
      setInvitation(result.token || "");
      setEmail("");
      toast.success(result.delivery === "email" ? "Запрошення передано поштовому шлюзу" : "Запрошення створено");
    });
  }
  return (
    <section className="panel p-5 mt-6" aria-label="Команда та ролі">
      <h2 className="font-semibold flex gap-2 items-center">
        <Users className="text-brand" size={19} /> Команда та доступ
      </h2>
      <p className="text-xs text-muted mt-2">
        Власник керує простором та доступом. До 3 учасників можуть працювати у
        бета-воркспейсі: власник і 2 запрошені особи.
      </p>
      {error && (
        <p role="alert" className="error-banner my-3">
          {error}{" "}
          <button
            className="underline"
            disabled={busy}
            onClick={() => void act(async () => {})}
          >
            Повторити
          </button>
        </p>
      )}
      {!data && !error && (
        <div className="flex gap-2 text-sm mt-4">
          <Spinner /> Завантаження команди…
        </div>
      )}
      {data && (
        <>
          <p className="text-sm mt-4">
            Ваша роль: <strong>{roleLabel[data.role]}</strong>
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-4">
            {ROLE_ORDER.map((key) => (
              <div
                className="rounded-xl bg-slate-50 dark:bg-slate-900 p-3"
                key={key}
              >
                <div className="text-xs text-muted">{roleLabel[key]}</div>
                <strong>
                  {data.role_used?.[key] ?? data.used[key] ?? (key === "owner" ? data.used.boss : 0)} / {data.limits[key] ?? "—"}
                </strong>
                {Number(data.role_pending?.[key] ?? data.pending[key] ?? 0) > 0 && (
                  <span className="block text-xs text-muted mt-1">
                    Зарезервовано запрошеннями: {data.role_pending?.[key] ?? data.pending[key]}
                  </span>
                )}
              </div>
            ))}
          </div>
          <p className="text-xs text-muted mt-3">
            AI-квитки тарифу:{" "}
            {data.ai_tickets_monthly === null
              ? "ліміт ще не визначено"
              : `${data.ai_tickets_monthly} / місяць`}
            . Використання та залишок доступні в розділі AI-квитків.
          </p>
          <div className="overflow-x-auto mt-4">
            <table
              className="data-table text-xs"
              aria-label="Учасники простору"
            >
              <thead>
                <tr>
                  <th>Учасник</th>
                  <th>Роль</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.members.map((member) => (
                  <tr key={member.id}>
                    <td>
                      <strong>{member.name}</strong>
                      <span className="block text-muted break-all">
                        {member.email || "Гість"}
                        {member.is_active ? " · Активний" : " · Неактивний"}
                      </span>
                    </td>
                    <td>
                      {canManageTeam &&
                      member.user_id !== user.id &&
                      member.role !== "owner" ? (
                        <select
                          className="input min-w-40"
                          aria-label={`Роль ${member.email}`}
                          disabled={busy}
                          value={member.role}
                          onChange={(event) => {
                            const next = event.target.value;
                            void act(async () => {
                              await request(
                                scope + "/members/" + member.id,
                                json("PATCH", {
                                  role: next,
                                  expected_role: member.role,
                                }),
                              );
                              toast.success("Роль оновлено");
                            });
                          }}
                        >
                          <option value="admin">Адміністратор</option>
                          <option value="manager">Менеджер</option>
                          <option value="content_editor">Редактор контенту</option>
                          <option value="packer">Пакувальник</option>
                          <option value="viewer">Спостерігач</option>
                        </select>
                      ) : (
                        roleLabel[member.role]
                      )}
                    </td>
                    <td>
                      {canManageTeam &&
                        member.user_id !== user.id &&
                        member.role !== "owner" && (
                          <button
                            className="text-red-600 underline"
                            disabled={busy}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Забрати доступ ${member.email}?`,
                                )
                              )
                                void act(async () => {
                                  await request(
                                    scope + "/members/" + member.id,
                                    json("DELETE"),
                                  );
                                  toast.success("Доступ забрано");
                                });
                            }}
                          >
                            Забрати доступ
                          </button>
                        )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {canManageTeam && (
            <>
              <form
                className="flex flex-wrap gap-3 items-end mt-5"
                onSubmit={invite}
              >
                <label className="field-label flex-1 min-w-44">
                  Електронна пошта запрошеного
                  <input
                    className="input"
                    type="email"
                    required
                    maxLength={320}
                    disabled={busy}
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </label>
                <label className="field-label">
                  Роль запрошення
                  <select
                    className="input"
                    disabled={busy}
                    value={role}
                    onChange={(event) => setRole(event.target.value as Role)}
                  >
                    {ROLE_ORDER.filter((value) => value !== "owner" || data.role === "owner").map((value) =>
                      <option key={value} value={value}>{roleLabel[value]}</option>,
                    )}
                  </select>
                </label>
                <button className="btn-primary" disabled={busy}>
                  {busy && <Spinner />} Створити запрошення
                </button>
              </form>
              <p className="text-xs text-muted mt-2">
                Запрошення резервує місце для цієї адреси на сім днів.
              </p>
              {invitation && (
                <div className="rounded-xl border border-emerald-300 p-3 mt-3">
                  <label className="field-label">
                    Код запрошення · показаний лише зараз
                    <input
                      className="input font-mono text-xs"
                      readOnly
                      value={invitation}
                      onFocus={(event) => event.target.select()}
                    />
                  </label>
                  <button
                    className="btn-secondary text-xs mt-2"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(invitation);
                        toast.success("Код скопійовано");
                      } catch {
                        toast.error("Виділіть і скопіюйте код вручну");
                      }
                    }}
                  >
                    Копіювати код
                  </button>
                </div>
              )}
              {data.invitations.map((entry) => (
                <div
                  className="flex flex-wrap justify-between gap-2 text-xs border-t border-slate-200 dark:border-slate-800 py-3 mt-3"
                  key={entry.id}
                >
                  <span className="break-all">
                    {entry.email} · {roleLabel[entry.role]} · Очікує підтвердження · до{" "}
                    {new Date(entry.expires_at).toLocaleDateString("uk-UA")}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {entry.link && <>
                      <button type="button" className="btn-secondary text-xs" onClick={() => {
                        void navigator.clipboard.writeText(new URL(entry.link!, location.origin).href)
                          .then(() => toast.success("Посилання скопійовано"))
                          .catch(() => toast.error("Не вдалося скопіювати посилання"));
                      }}>Копіювати посилання</button>
                      <button type="button" className="btn-secondary text-xs" onClick={() => setEmailPreview(entry)}>Відкрити тестовий лист</button>
                    </>}
                  {(entry.role !== "owner" || data.role === "owner") && <button
                    className="underline text-muted"
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        await request(
                          scope + "/invitations/" + entry.id,
                          json("DELETE"),
                        );
                      })
                    }
                  >
                    Скасувати запрошення
                  </button>}
                  </div>
                </div>
              ))}
              {data.role === "owner" && <div className="border-t border-slate-200 dark:border-slate-800 mt-6 pt-5">
                <h3 className="text-sm font-semibold">Додаткові місця</h3>
                {data.billing_enabled ? (
                  <a href="#billing" className="btn-primary mt-3">
                    Придбати місця через Monobank
                  </a>
                ) : (
                  <>
                    <p className="text-xs text-muted mt-2">
                      Оплата поки недоступна. Можна зберегти заявку; вона не
                      збільшує ліміти й не списує кошти.
                    </p>
                    <form
                      className="flex flex-wrap items-end gap-3 mt-3"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void act(async () => {
                          await request(
                            scope + "/seat-requests",
                            json("POST", {
                              role: seatRole,
                              quantity,
                              request_key: orderKey.current,
                            }),
                          );
                          orderKey.current = crypto.randomUUID();
                          toast.success(
                            "Заявку збережено; місця ще не активовані",
                          );
                        });
                      }}
                    >
                      <label className="field-label">
                        Тип місця
                        <select
                          className="input"
                          disabled={busy}
                          value={seatRole}
                          onChange={(event) =>
                            setSeatRole(event.target.value as Role)
                          }
                        >
                          <option value="manager">Менеджер</option>
                          <option value="viewer">Спостерігач</option>
                        </select>
                      </label>
                      <label className="field-label">
                        Кількість
                        <input
                          className="input w-24"
                          type="number"
                          required
                          min={1}
                          max={100}
                          disabled={busy}
                          value={quantity}
                          onChange={(event) =>
                            setQuantity(Number(event.target.value))
                          }
                        />
                      </label>
                      <button
                        className="btn-secondary"
                        disabled={
                          busy ||
                          data.seat_requests.some(
                            (order) => order.status === "pending",
                          )
                        }
                      >
                        Зберегти заявку
                      </button>
                    </form>
                    {data.seat_requests.map((order) => (
                      <p className="text-xs text-muted mt-2" key={order.id}>
                        {order.quantity} × {order.role} ·{" "}
                        {order.status === "pending"
                          ? "Очікує підключення оплати"
                          : order.status === "fulfilled"
                            ? "Активовано"
                            : "Скасовано"}
                      </p>
                    ))}
                  </>
                )}
              </div>}
            </>
          )}
        </>
      )}
      {!user.is_guest && (
        <form
          className="border-t border-slate-200 dark:border-slate-800 mt-6 pt-5 flex flex-wrap gap-3 items-end"
          onSubmit={(event) => {
            event.preventDefault();
            void act(async () => {
              await request(
                "/team-invitations/accept",
                json("POST", { token: token.trim() }),
              );
              setToken("");
              toast.success("Запрошення прийнято. Оберіть простір у меню");
            });
          }}
        >
          <label className="field-label flex-1 min-w-44">
            Прийняти запрошення
            <input
              className="input font-mono text-xs"
              aria-label="Код для вступу до команди"
              required
              pattern="[A-Za-z0-9_-]{43}"
              disabled={busy}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="Вставте код запрошення"
            />
          </label>
          <button className="btn-secondary" disabled={busy}>
            Приєднатися
          </button>
        </form>
      )}
      {emailPreview?.link && <AccountMailPreview
        title="Запрошення до команди"
        recipient={emailPreview.email}
        message={`${user.name} запрошує вас до простору «${workspace.name}». Ваша роль: ${roleLabel[emailPreview.role]}.`}
        href={emailPreview.link.split("#")[1]}
        action="Прийняти запрошення"
        onClose={() => setEmailPreview(undefined)}
      />}
    </section>
  );
}
