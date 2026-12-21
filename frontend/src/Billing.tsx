import { showError } from "./notices";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  CreditCard,
  History,
  ShieldCheck,
  Sparkles,
  Truck,
  Package,
} from "lucide-react";
import toast from "react-hot-toast";
import { json, request, workspacePath, getAddons, toggleAddon } from "./api";
import { Modal, Spinner } from "./components";
import { PaymentCenter } from "./PaymentCenter";
import { isWorkspaceOwner } from "./permissions";
import type {
  Plan,
  PlanName,
  Subscription,
  SubscriptionEvent,
  User,
  Workspace,
  Addon,
  AddonId,
} from "./types";

const names: PlanName[] = ["START", "GROWTH", "SCALE"];
const number = (value: number) => value.toLocaleString("uk-UA");
type PendingChange = { plan: PlanName; mcp_enabled: boolean; addons: Record<AddonId, boolean> };

function features(plan: Plan): string[] {
  const result = [
    `${plan.marketplaces} маркетплейсів`,
    `${number(plan.sku_limit)} SKU у каталозі`,
    `${plan.updates_per_hour} оновлення на годину`,
    `${plan.suppliers} ${plan.suppliers === 1 ? "посилання" : plan.suppliers === 2 ? "посилання" : "посилань"} постачальників`,
    `Стандартний імпорт ${plan.standard_import.replace("/", " / ")}`,
    `${plan.managers} ${plan.managers === 1 ? "контент-менеджер" : "контент-менеджерів"}`,
    `1 Owner · ${plan.workers ?? (plan.managers === 1 ? 2 : plan.managers === 3 ? 5 : 10)} Worker`,
    plan.support,
  ];
  if (plan.basic_upload) result.splice(2, 0, "Базове завантаження товарів");
  if (typeof plan.ai_tickets_monthly === "number")
    result.push(`${number(plan.ai_tickets_monthly)} AI-квитків на місяць`);
  if (plan.rozetka_parser)
    result.splice(plan.basic_upload ? 3 : 2, 0, "Парсер Rozetka");
  return result;
}

function addonFeatures(addon: Addon): string[] {
  return addon.features;
}

export function Billing({
  workspace,
  user,
  onChange,
}: {
  workspace: Workspace;
  user: User;
  onChange: (current: Subscription) => void;
}) {
  const [plans, setPlans] = useState<Record<PlanName, Plan> | null>(null);
  const [addons, setAddons] = useState<Record<AddonId, Addon> | null>(null);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [history, setHistory] = useState<SubscriptionEvent[]>([]);
  const [mcp, setMcp] = useState<Record<PlanName, boolean>>({
    START: false,
    GROWTH: false,
    SCALE: false,
  });
  const [addonState, setAddonState] = useState<Record<AddonId, boolean>>({
    TTN: false,
  });
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showPayments, setShowPayments] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const notify = useRef(onChange);
  notify.current = onChange;
  const scope = workspacePath(workspace.id, "/subscription");
  const isOwner = isWorkspaceOwner(workspace);

  const load = useCallback(async () => {
    const id = ++sequence.current;
    setLoading(true);
    setError("");
    try {
      const [catalogue, current, changes] = await Promise.all([
        request<Record<PlanName, Plan>>("/plans"),
        request<Subscription>(scope),
        request<SubscriptionEvent[]>(scope + "/history"),
      ]);
      const addonCatalogue = user.is_guest || !isOwner
        ? { addons: [] }
        : await getAddons(workspace.id);
      if (id !== sequence.current) return;
      setPlans(catalogue);
      setAddons(addonCatalogue.addons.reduce((acc, a) => ({ ...acc, [a.id]: a }), {} as Record<AddonId, Addon>));
      setSubscription(current);
      notify.current(current);
      setHistory(changes);
      setMcp({
        START: current.mcp_enabled,
        GROWTH: current.mcp_enabled,
        SCALE: current.mcp_enabled,
      });
      setAddonState({
        TTN: current.addons?.TTN ?? false,
      });
    } catch (failure) {
      if (id === sequence.current) setError((failure as Error).message);
    } finally {
      if (id === sequence.current) setLoading(false);
    }
  }, [isOwner, scope, user.is_guest, workspace.id]);
  useEffect(() => {
    void load();
    return () => {
      sequence.current++;
    };
  }, [load]);

  async function apply() {
    if (!pending || !subscription) return;
    setBusy(true);
    setError("");
    try {
      const next = await request<Subscription>(
        scope,
        json("PUT", {
          ...pending,
          expected_plan: subscription.plan,
          expected_mcp_enabled: subscription.mcp_enabled,
          expected_addons: subscription.addons,
        }),
      );
      setSubscription(next);
      setMcp({
        START: next.mcp_enabled,
        GROWTH: next.mcp_enabled,
        SCALE: next.mcp_enabled,
      });
      setAddonState({
        TTN: next.addons?.TTN ?? false,
      });
      setPending(null);
      notify.current(next);
      toast.success("Підписку оновлено. Кошти не списано");
      try {
        setHistory(await request<SubscriptionEvent[]>(scope + "/history"));
      } catch {
        toast.error("Підписку збережено. Оновіть сторінку, щоб побачити історію");
      }
    } catch (failure) {
      setError((failure as Error).message);
      showError(failure);
    } finally {
      setBusy(false);
    }
  }

  async function toggleAddonHandler(addonId: AddonId, enabled: boolean) {
    if (!subscription || busy) return;
    setBusy(true);
    try {
      await toggleAddon(workspace.id, addonId, enabled);
      setAddonState(prev => ({ ...prev, [addonId]: enabled }));
      const refreshed = await request<Subscription>(scope);
      setSubscription(refreshed);
      toast.success(enabled ? `Аддон ${addonId} увімкнено` : `Аддон ${addonId} вимкнено`);
    } catch (failure) {
      setError((failure as Error).message);
      showError(failure);
    } finally {
      setBusy(false);
    }
  }

  if (subscription?.billing_mode === "monobank" && !user.is_guest) {
    return (
      <>
        <div className="section-kicker">ПРОФІЛЬ ТА НАЛАШТУВАННЯ</div>
        <h1 className="page-title mt-2">План для вашого масштабу</h1>
        {subscription.can_manage ? (
          <PaymentCenter key={workspace.id} workspace={workspace} onChange={load} />
        ) : (
          <p className="panel p-6 mt-7 text-sm">
            Оплатою керує Owner цього простору. Поточний тариф:{" "}
            {subscription.plan}.
          </p>
        )}
      </>
    );
  }
  return (
    <>
      <div className="section-kicker">ПРОФІЛЬ ТА НАЛАШТУВАННЯ</div>
      <h1 className="page-title mt-2">План для вашого масштабу</h1>
      <p className="text-muted text-sm mt-3">
        Оберіть тариф для свого каталогу. Підписка та доступ AI-асистента
        налаштовуються для кожного простору окремо.
      </p>
      {loading ? (
        <div className="panel p-10 mt-7 flex items-center gap-3 text-sm text-muted" role="status">
          <Spinner /> Завантажуємо тарифи…
        </div>
      ) : error && !pending ? (
        <div className="error-banner mt-7" role="alert">
          {error}
          <button className="underline ml-3" onClick={load}>
            Повторити
          </button>
        </div>
      ) : null}
      {subscription && plans && addons && (
        <>
          <section className="panel p-6 mt-7" aria-label="Поточна підписка">
            <div className="flex flex-wrap items-center gap-4">
              <span className="rounded-xl bg-emerald-50 dark:bg-emerald-900/40 text-brand p-3">
                <CreditCard size={24} />
              </span>
              <div>
                <h2 className="text-base font-semibold">
                  {user.is_guest
                    ? "Пробний простір"
                    : `Ваш тариф: ${subscription.plan}`}
                </h2>
                <p className="text-xs text-muted mt-1">
                  {workspace.name} ·{" "}
                  {user.is_guest
                    ? "Тимчасовий доступ"
                    : `€${subscription.monthly_price} / місяць`}
                </p>
              </div>
              <span className="status status-gray ml-auto">
                Бета · оплата ще не підключена
              </span>
            </div>
            <div className="grid sm:grid-cols-4 gap-5 mt-6">
              <div>
                <div className="text-xs text-muted">Використано SKU</div>
                <div className="text-xl font-semibold mt-1 tabular-nums">
                  {number(subscription.used)}{" "}
                  <span className="text-sm text-muted font-normal">
                    / {number(subscription.sku_limit)}
                  </span>
                </div>
              </div>
              <div>
                <div className="text-xs text-muted">
                  Вільно для нових товарів
                </div>
                <div className="text-xl font-semibold mt-1 tabular-nums">
                  {number(subscription.sku_remaining)}{" "}
                  <span className="text-sm text-muted font-normal">SKU</span>
                </div>
              </div>
              <div>
                <div className="text-xs text-muted">AI-асистент</div>
                <div className="text-sm font-semibold mt-2 flex items-center gap-1.5">
                  <Sparkles size={15} className="text-brand" />
                  {subscription.mcp_enabled
                    ? "Доступ увімкнено"
                    : "Доступ вимкнено"}
                </div>
              </div>
              <div>
                <div className="text-xs text-muted">TTN автодрук</div>
                <div className="text-sm font-semibold mt-2 flex items-center gap-1.5">
                  <Truck size={15} className="text-brand" />
                  {subscription.addons?.TTN
                    ? "Увімкнено"
                    : "Вимкнено"}
                </div>
              </div>
            </div>
            <div
              className="progress-track mt-5"
              role="progressbar"
              aria-label="Використання ліміту SKU"
              aria-valuenow={subscription.used}
              aria-valuemax={subscription.sku_limit}
              aria-valuemin={0}
            >
              <div
                style={{
                  width: `${Math.min(100, subscription.utilization_percent)}%`,
                  background:
                    subscription.utilization_percent >= 90
                      ? "#d97706"
                      : undefined,
                }}
              />
            </div>
            <p className="text-xs text-muted mt-2">
              Менеджери: {subscription.managers_used} /{" "}
              {subscription.managers_limit} · ліміти перевіряються сервером під
              час створення товарів.
            </p>
            {subscription.used >= subscription.sku_limit && (
              <p className="error-banner mt-4" role="status">
                Ліміт SKU досягнуто. Видаліть зайві товари або оберіть тариф із
                більшим каталогом.
              </p>
            )}
          </section>
          {!subscription.can_manage && (
            <p className="error-banner mt-4" role="status">
              {subscription.readonly_reason}
              {user.is_guest
                ? ". Пробний простір має обмеження тимчасового доступу."
                : "."}
            </p>
          )}
          <section className="grid xl:grid-cols-3 gap-5 mt-8" aria-label="Тарифи">
            {names.map((name) => {
              const plan = plans[name];
              const current = subscription.plan === name;
              const unchanged =
                current && mcp[name] === subscription.mcp_enabled && addonState.TTN === subscription.addons?.TTN;
              const tooManyCards =
                !user.is_guest && subscription.used > plan.sku_limit;
              const tooManyMembers =
                subscription.managers_used +
                  (subscription.managers_pending || 0) >
                  plan.managers + (subscription.extra_manager_seats || 0) ||
                (subscription.workers_used || 0) +
                  (subscription.workers_pending || 0) >
                  (plan.workers ??
                    (name === "START" ? 2 : name === "GROWTH" ? 5 : 10)) +
                    (subscription.extra_worker_seats || 0);
              const reason = tooManyCards
                ? `Зараз ${number(subscription.used)} SKU; ліміт — ${number(plan.sku_limit)}`
                : tooManyMembers
                  ? "Учасники та активні запрошення перевищують ліміти ролей цього тарифу"
                  : null;
              return (
                <article
                  key={name}
                  className={`plan-card flex flex-col ${plan.popular ? "popular" : ""}`}
                  aria-labelledby={`plan-${name}`}
                >
                  {plan.popular && (
                    <div className="popular-label">ПОПУЛЯРНИЙ</div>
                  )}
                  <div className="flex justify-between items-center gap-2 mt-2 h-6">
                    <h2 id={`plan-${name}`} className="section-kicker">
                      {name}
                    </h2>
                    {current && !user.is_guest && (
                      <span className="status status-green">Поточний</span>
                    )}
                  </div>
                  <div className="flex items-end gap-2 mt-5">
                    <span className="text-4xl font-semibold tracking-tight">
                      €{name === "START" ? 0 : name === "GROWTH" ? 3 : 5}
                    </span>
                    <span className="text-sm text-muted mb-1">/ місяць</span>
                  </div>
                  <p className="text-xs text-muted mt-2">
                    {name === "START"
                      ? "Для впевненого старту"
                      : name === "GROWTH"
                        ? "Для бізнесу, що зростає"
                        : "Для великих команд та асортиментів"}
                  </p>
                  <div className="h-px bg-slate-100 dark:bg-slate-800 my-6" />
                  <ul className="space-y-3 text-sm flex-1">
                    {features(plan).map((feature) => (
                      <li className="flex items-center gap-2.5" key={feature}>
                        <Check size={15} className="text-brand shrink-0" />
                        {feature}
                      </li>
                    ))}
                  </ul>
                  <label className="flex gap-2 items-start text-xs leading-5 p-3 mt-6 rounded-lg bg-slate-50 dark:bg-slate-900">
                    <input
                      className="mt-1"
                      type="checkbox"
                      aria-label={`Додати MCP до ${name}`}
                      checked={mcp[name]}
                      disabled={busy || loading || !subscription.can_manage}
                      onChange={(event) =>
                        setMcp({ ...mcp, [name]: event.target.checked })
                      }
                    />
                    Додати MCP (доступ AI-асистента) <span className="status status-amber ml-auto">Beta</span>
                  </label>
                  <p className="text-[10px] text-muted mt-2">
                    {plan.mcp_price === null
                      ? "Вартість MCP ще не визначена"
                      : `MCP: €${plan.mcp_price} / місяць`}
                  </p>
                  <button
                    className={`w-full justify-center mt-5 ${plan.popular ? "btn-primary" : "btn-secondary"}`}
                    disabled={
                      busy ||
                      loading ||
                      !subscription.can_manage ||
                      unchanged ||
                      !!reason
                    }
                    onClick={() => {
                      setError("");
                      setPending({ plan: name, mcp_enabled: mcp[name], addons: addonState });
                    }}
                  >
                    {current ? <CheckCircle2 size={16} /> : null}
                    {current
                      ? unchanged
                        ? "Поточний тариф"
                        : "Зберегти налаштування"
                      : `Обрати ${name}`}
                  </button>
                  <div className="min-h-9 mt-3">
                    {reason && (
                      <p className="text-xs text-amber-700 dark:text-amber-300">
                        {reason}
                      </p>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
          {/* Addons Section */}
          <section className="mt-8" aria-label="Аддони">
            <h2 className="section-kicker mb-4">ДОДАТКОВІ МОЖЛИВОСТІ</h2>
            <div className="grid sm:grid-cols-2 gap-5">
              {(Object.entries(addons) as [AddonId, Addon][])
                .filter(([, addon]) => addon.id !== "TTN")
                .map(([id, addon]) => {
                const enabled = addonState[id] ?? false;
                return (
                  <article key={id} className="plan-card flex flex-col addon-card">
                    <div className="flex justify-between items-center gap-2 mt-2 h-6">
                      <h2 className="section-kicker">{addon.label}</h2>
                    </div>
                    <div className="flex items-end gap-2 mt-5">
                      <span className="text-4xl font-semibold tracking-tight">
                        €{addon.price}
                      </span>
                      <span className="text-sm text-muted mb-1">/ місяць</span>
                    </div>
                    <p className="text-xs text-muted mt-2">{addon.description}</p>
                    <div className="h-px bg-slate-100 dark:bg-slate-800 my-6" />
                    <ul className="space-y-3 text-sm flex-1">
                      {addonFeatures(addon).map((feature) => (
                        <li className="flex items-center gap-2.5" key={feature}>
                          <Package size={15} className="text-brand shrink-0" />
                          {feature}
                        </li>
                      ))}
                    </ul>
                    <label className="flex gap-2 items-start text-xs leading-5 p-3 mt-6 rounded-lg bg-slate-50 dark:bg-slate-900">
                      <input
                        className="mt-1"
                        type="checkbox"
                        aria-label={`Увімкнути ${addon.label}`}
                        checked={enabled}
                        disabled={true}
                        onChange={(event) => toggleAddonHandler(id, event.target.checked)}
                      />
                      {enabled ? "Увімкнено" : "Увімкнути"}
                    </label>
                    <p className="text-[10px] text-muted mt-2">
                      {enabled ? "Аддон активний" : "Доступний при оплаченому тарифі"}
                    </p>
                  </article>
                );
              })}
            </div>
          </section>
          <div className="panel p-4 mt-5 flex items-start gap-3">
            <ShieldCheck size={17} className="text-brand shrink-0 mt-1" />
            <p className="text-xs text-muted leading-6">
              У бета-версії зміна тарифу застосовує ліміти без списання коштів.
              Платіжний шлюз буде підключено окремо. Тарифні можливості на
              кшталт парсера Rozetka й автоматичних оновлень не означають
              підключення цих сервісів — доступні інтеграції показані в
              налаштуваннях.
            </p>
          </div>
          <section
            className="panel mt-7 overflow-hidden"
            aria-label="Історія підписки"
          >
            <header className="px-5 py-4 flex items-center gap-2 border-b border-slate-100 dark:border-slate-800">
              <History size={17} className="text-brand" />
              <h2 className="font-semibold text-sm">Історія змін підписки</h2>
            </header>
            {history.length ? (
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>ДАТА</th>
                      <th>ТАРИФ</th>
                      <th>AI-АСИСТЕНТ</th>
                      <th>TTN АДДОН</th>
                      <th>СТАН</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((event) => (
                      <tr key={event.id}>
                        <td className="text-xs whitespace-nowrap">
                          {new Date(event.created_at).toLocaleString("uk-UA")}
                        </td>
                        <td className="text-xs">
                          <span className="inline-flex gap-2 items-center">
                            {event.previous_plan}
                            <ArrowRight size={13} />
                            <strong>{event.plan}</strong>
                          </span>
                        </td>
                        <td className="text-xs">
                          {event.mcp_enabled ? "Увімкнено" : "Вимкнено"}
                        </td>
                        <td className="text-xs">
                          {event.addons?.TTN ? "Увімкнено" : "Вимкнено"}
                        </td>
                        <td>
                          <span className="status status-gray">
                            Бета · без списання
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="p-5 text-sm text-muted">
                Зміни тарифу та доступу AI-асистента з’являться тут після
                збереження.
              </p>
            )}
          </section>
        </>
      )}
      {subscription?.billing_mode === "beta" &&
        subscription.can_manage &&
        !user.is_guest && (
          <details className="panel p-5 mt-6" onToggle={(event) => setShowPayments(event.currentTarget.open)}>
            <summary className="cursor-pointer font-semibold text-sm">
              Monobank: оплата тарифів, AI-квитків і місць
            </summary>
            {showPayments && (
              <PaymentCenter key={workspace.id} workspace={workspace} onChange={load} />
            )}
          </details>
        )}
      {pending && plans && subscription && (
        <Modal title="Підтвердьте зміну підписки" onClose={() => { if (!busy) setPending(null); }}>
          <div className="space-y-5">
            <div className="flex items-center gap-3 rounded-xl bg-emerald-50 dark:bg-emerald-950 p-4">
              <span className="text-sm">{subscription.plan}</span>
              <ArrowRight size={17} className="text-brand" />
              <strong>{pending.plan}</strong>
              <span className="text-sm text-muted ml-auto">
                €{plans[pending.plan].price} / місяць
              </span>
            </div>
            <p className="text-sm leading-7">
              Ліміт каталогу:{" "}
              <strong>{number(plans[pending.plan].sku_limit)} SKU</strong>.
              Доступ AI-асистента буде{" "}
              {pending.mcp_enabled ? "увімкнено" : "вимкнено"}.
              TTN аддон: {pending.addons.TTN ? "увімкнено" : "вимкнено"}.
            </p>
            <p className="text-xs text-muted leading-6">
              Це зміна налаштувань у бета-версії. Кошти не списуються; платіжних
              реквізитів не потрібно.
            </p>
            {error && (
              <p className="error-banner" role="alert">
                {error}
                <button
                  className="underline block mt-1"
                  disabled={busy}
                  onClick={() => { setPending(null); void load(); }}
                >
                  Оновити дані підписки
                </button>
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button className="btn-secondary" disabled={busy} onClick={() => setPending(null)}>
                Скасувати
              </button>
              <button className="btn-primary" disabled={busy} onClick={apply}>
                {busy ? <Spinner /> : <Check size={16} />} Застосувати в
                бета-режимі
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}