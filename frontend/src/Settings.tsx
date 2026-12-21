import { showError } from "./notices";
import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { Link2, ShieldCheck } from "lucide-react";
import toast from "react-hot-toast";
import { json, request, workspacePath } from "./api";
import { Spinner } from "./components";
import { PromTokenSettings } from "./PromTokenSettings";
import { OpenRouterSettings } from "./OpenRouterSettings";
import { TeamSettings } from "./TeamSettings";
import { SecuritySettings } from "./SecuritySettings";
import { ExperienceSettings } from "./ExperienceSettings";
import { TicketSettings } from "./TicketSettings";
import { FeedsPanel } from "./FeedsPanel";
import { IntegrationHub } from "./IntegrationHub";
import { GoogleAccountSettings } from "./GoogleAccountSettings";
import { can } from "./permissions";
import { usePermissions } from "./usePermissions";
import type { User, Workspace } from "./types";

export function Settings({
  workspace,
  user,
  onProfileChange,
  dark,
  onTheme,
}: {
  workspace: Workspace;
  user: User;
  onProfileChange: () => void;
  dark: boolean;
  onTheme: (dark: boolean) => void;
}) {
  const permissions = usePermissions(workspace);
  const [searchParams] = useSearchParams();
  useEffect(() => {
    if (searchParams.get("section") === "openrouter")
      document.getElementById("openrouter-settings")?.scrollIntoView({ block: "start" });
  }, [searchParams]);
  const [name, setName] = useState(user.name);
  async function saveProfile(event: FormEvent) {
    event.preventDefault();
    try {
      await request("/auth/profile", json("PATCH", { name }));
      onProfileChange();
      toast.success("Профіль оновлено");
    } catch (e) {
      showError(e);
    }
  }
  const [spreadsheet, setSpreadsheet] = useState("");
  const [worksheet, setWorksheet] = useState("Products");
  const [email, setEmail] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [deleteConsent, setDeleteConsent] = useState(false);
  const [systemStatus, setSystemStatus] = useState<Record<string, unknown> | null>(null);
  const [feedback, setFeedback] = useState({ report_type: "general", rating: "5", message: "" });
  const scope = workspacePath(workspace.id);
  useEffect(() => {
    request<{
      items: {
        destination: string;
        config: Record<string, string>;
        configured: boolean;
      }[];
      service_account_email: string | null;
    }>(scope + "/connections")
      .then((data) => {
        setEmail(data.service_account_email);
        data.items.forEach((c) => {
          if (c.destination === "google_sheets") {
            setSpreadsheet(c.config.spreadsheet_id || "");
            setWorksheet(c.config.worksheet || "Products");
          }
        });
      })
      .catch((e) => setError(e.message));
  }, [scope]);
  useEffect(() => {
    request<Record<string, unknown>>("/system/status")
      .then(setSystemStatus)
      .catch(() => setSystemStatus(null));
  }, []);
  async function save(event: FormEvent, destination: string) {
    event.preventDefault();
    setBusy(destination);
    setError("");
    try {
      await request(
        scope + "/connections",
        json("PUT", {
          destination,
          spreadsheet_id: spreadsheet,
          worksheet,
          token: "",
        }),
      );
      toast.success("Підключення збережено");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function initialize() {
    setBusy("initialize");
    setError("");
    try {
      await request(
        scope + "/connections/google_sheets/initialize",
        json("POST"),
      );
      toast.success("Аркуш готовий до синхронізації");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function resetData() {
    if (!window.confirm("Стерти всі товари та дані цього простору? Акаунт залишиться.")) return;
    setBusy("reset");
    try {
      await request(workspacePath(workspace.id, "/workspace/reset-data"), json("POST"));
      toast.success("Дані простору стерто");
      onProfileChange();
    } catch (e) {
      showError(e);
    } finally {
      setBusy("");
    }
  }
  async function deleteAccount() {
    if (!deleteConsent) return;
    if (!window.confirm("Видалити акаунт остаточно? Цю дію неможливо скасувати.")) return;
    setBusy("delete-account");
    try {
      await request("/auth/account", json("DELETE"));
      location.href = "/";
    } catch (e) {
      showError(e);
    } finally {
      setBusy("");
    }
  }
  async function sendFeedback(event: FormEvent) {
    event.preventDefault();
    setBusy("feedback");
    try {
      await request("/beta/feedback", json("POST", { ...feedback, rating: Number(feedback.rating), page_context: location.hash }));
      toast.success("Відгук надіслано");
      setFeedback({ report_type: "general", rating: "5", message: "" });
    } catch (e) {
      showError(e);
    } finally {
      setBusy("");
    }
  }
  return (
    <>
      <div className="section-kicker">ВАШІ ПІДКЛЮЧЕННЯ</div>
      <h1 className="page-title mt-2">Налаштування простору</h1>
      <p className="text-muted text-sm mt-3">
        {workspace.name} ·{" "}
        {workspace.account_type === "FOP" ? "ФОП" : "Компанія"}
      </p>
      <div className="panel p-6 mt-7 flex items-center gap-4">
        <ShieldCheck className="text-brand" size={27} />
        <div>
          <strong className="text-sm">
            {user.email || "Тимчасовий гостьовий акаунт"}
          </strong>
          <p className="text-xs text-muted mt-1">
            {user.is_guest
              ? `Доступ до ${new Date(user.expires_at!).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" })}. Зовнішні підключення вимкнені.`
              : "Ключі інтеграцій зберігаються зашифрованими. Дані ізольовані в межах робочого простору."}
          </p>
        </div>
      </div>
      <form
        className="panel p-5 mt-5 flex flex-wrap gap-4 items-end"
        onSubmit={saveProfile}
      >
        <label className="field-label flex-1 min-w-48">
          Ім’я у профілі
          <input
            className="input"
            required
            minLength={2}
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <button className="btn-secondary">Зберегти профіль</button>
      </form>
      <GoogleAccountSettings key={user.id} user={user} />
      <section className="panel p-5 mt-5">
        <h2 className="font-semibold">Статус системи</h2>
        {systemStatus ? (
          <dl className="mt-3 space-y-1 text-sm">
            <div className="flex flex-wrap gap-2"><dt className="font-medium">Доступність</dt><dd>{systemStatus.status === "operational" ? "Система працює" : "Стан уточнюється"}</dd></div>
            <div className="flex flex-wrap gap-2"><dt className="font-medium">Середовище</dt><dd>{systemStatus.environment === "local" ? "Локальне" : "Серверне"}</dd></div>
          </dl>
        ) : (
          <p className="mt-2 text-xs text-muted">Статус тимчасово недоступний.</p>
        )}
      </section>
      <form onSubmit={sendFeedback} className="panel p-5 mt-5 space-y-3">
        <h2 className="font-semibold">Залишити відгук</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="field-label">Тип
            <select className="input" value={feedback.report_type} onChange={(e) => setFeedback({ ...feedback, report_type: e.target.value })}>
              <option value="general">Загальний</option>
              <option value="bug">Помилка</option>
              <option value="recommendation">Рекомендація</option>
            </select>
          </label>
          <label className="field-label">Оцінка
            <select className="input" value={feedback.rating} onChange={(e) => setFeedback({ ...feedback, rating: e.target.value })}>
              {[1,2,3,4,5].map((rating) => <option key={rating} value={rating}>{rating}</option>)}
            </select>
          </label>
        </div>
        <label className="field-label">Повідомлення
          <textarea className="input min-h-24 w-full" required value={feedback.message} onChange={(e) => setFeedback({ ...feedback, message: e.target.value })} />
        </label>
        <button type="submit" className="btn-secondary" disabled={busy === "feedback"}>{busy === "feedback" && <Spinner />} Надіслати відгук</button>
      </form>
      {permissions.canDeleteWorkspace && !user.is_guest && (
        <section className="panel mt-5 border border-red-300 p-5 dark:border-red-900">
          <h2 className="font-semibold text-red-600">Небезпечні дії</h2>
          <button type="button" className="btn-secondary mt-4" onClick={resetData} disabled={busy === "reset"}>
            Стерти всі дані (акаунт залишиться)
          </button>
          <label className="mt-5 flex items-start gap-3 text-xs text-muted">
            <input type="checkbox" checked={deleteConsent} onChange={(e) => setDeleteConsent(e.target.checked)} />
            Я прочитав(ла) попередження і згоден(на)
          </label>
          <button type="button" className="btn-primary mt-3" onClick={deleteAccount} disabled={!deleteConsent || busy === "delete-account"}>
            Видалити акаунт
          </button>
        </section>
      )}
      <IntegrationHub key={workspace.id + ":hybrid"} workspace={workspace} user={user} settings />
      <TeamSettings
        key={workspace.id}
        workspace={workspace}
        user={user}
        onChange={onProfileChange}
      />
      <ExperienceSettings
        user={user}
        dark={dark}
        onTheme={onTheme}
        onChange={onProfileChange}
      />
      <SecuritySettings workspace={workspace} user={user} />
      <TicketSettings key={workspace.id} workspace={workspace} />
      {can(workspace, "products:export") && (
        <FeedsPanel
          key={workspace.id + ":feeds"}
          workspace={workspace}
          user={user}
        />
      )}
      {error && (
        <p className="error-banner mt-4" role="alert">
          {error}
        </p>
      )}
      <div className="grid lg:grid-cols-2 gap-6 mt-6">
        <form
          onSubmit={(e) => save(e, "google_sheets")}
          className="panel p-6 space-y-4"
        >
          <div className="flex justify-between">
            <h2 className="font-semibold flex items-center gap-2">
              <Link2 size={18} className="text-brand" /> Google Sheets
            </h2>
            <span className="status status-gray">API</span>
          </div>
          <p className="text-sm text-muted leading-6">
            Додайте service account як редактора таблиці, збережіть підключення
            та підготуйте заголовки.
          </p>
          {email ? (
            <code className="block text-xs break-all bg-slate-50 dark:bg-slate-900 rounded-lg p-3">
              {email}
            </code>
          ) : (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              Service account ще не підключений на сервері.
            </p>
          )}
          <label className="field-label">
            URL або ID таблиці
            <input
              className="input"
              required
              value={spreadsheet}
              onChange={(e) => setSpreadsheet(e.target.value)}
              placeholder="https://docs.google.com/spreadsheets/d/…"
            />
          </label>
          <label className="field-label">
            Назва аркуша
            <input
              className="input"
              required
              maxLength={100}
              value={worksheet}
              onChange={(e) => setWorksheet(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              className="btn-primary"
              disabled={
                !!busy || user.is_guest || !can(workspace, "settings:manage")
              }
            >
              {busy === "google_sheets" && <Spinner />} Зберегти
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={
                !!busy ||
                user.is_guest ||
                !spreadsheet ||
                !can(workspace, "settings:manage")
              }
              onClick={initialize}
            >
              {busy === "initialize" && <Spinner />} Підготувати аркуш
            </button>
          </div>
          <p className="text-xs text-muted">
            Існуючі рядки не видаляються. Синхронізація додає нові рядки.
          </p>
        </form>
        {can(workspace, "products:export") ? (
          <PromTokenSettings workspaceId={workspace.id} user={user} />
        ) : (
          <div className="panel p-6 text-sm text-muted">
            Ключами Prom.ua керує Boss. Експорт на маркетплейси доступний Boss і
            Manager.
          </div>
        )}
        <OpenRouterSettings
          key={workspace.id + ":openrouter-settings"}
          workspace={workspace}
          user={user}
          variant="panel"
        />
      </div>
    </>
  );
}
