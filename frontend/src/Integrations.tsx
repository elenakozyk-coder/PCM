import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  XCircle,
} from "lucide-react";
import toast from "react-hot-toast";
import { json, request, workspacePath } from "./api";
import { Spinner } from "./components";
import { PromTokenSettings } from "./PromTokenSettings";
import { OpenRouterSettings } from "./OpenRouterSettings";
import { can } from "./permissions";
import { showError } from "./notices";
import type { User, Workspace } from "./types";

type Platform = "rozetka" | "shopify";
type Connection = {
  platform: Platform;
  configured: boolean;
  verified: boolean;
};
const platforms: {
  id: Platform;
  name: string;
  mark: string;
  color: string;
  description: string;
}[] = [
  {
    id: "rozetka",
    name: "Rozetka",
    mark: "R",
    color: "#64cc76",
    description:
      "Підготуйте ключ продавця. XML-фіди та їхні налаштування доступні у вашому просторі.",
  },
  {
    id: "shopify",
    name: "Shopify",
    mark: "S",
    color: "#a7cf62",
    description:
      "Збережіть Admin API token для майбутнього підключення каталогу вашого магазину.",
  },
];

function CredentialCard({
  platform,
  connection,
  disabled,
  onSave,
}: {
  platform: (typeof platforms)[number];
  connection?: Connection;
  disabled: boolean;
  onSave: (platform: Platform, token: string) => Promise<void>;
}) {
  const [token, setToken] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (lock.current || disabled || !connection || !token.trim()) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await onSave(platform.id, token.trim());
      setToken("");
      toast.success(`${platform.name}: ключ збережено`);
    } catch (cause) {
      setError((cause as Error).message);
      showError(cause);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={save}
      className="panel integration-card"
      aria-label={`Інтеграція ${platform.name}`}
      style={{ "--platform": platform.color } as CSSProperties}
    >
      <div className="flex justify-between gap-3 items-center mb-5">
        <span className="integration-symbol">{platform.mark}</span>
        <span
          className={`connection-status ${connection?.configured ? "connected" : ""}`}
        >
          {connection ? (
            connection.configured ? (
              <CheckCircle2 size={13} />
            ) : (
              <XCircle size={13} />
            )
          ) : (
            <Spinner />
          )}
          {connection
            ? connection.configured
              ? "Ключ збережено"
              : "Не підключено"
            : "Завантаження…"}
        </span>
      </div>
      <h2>{platform.name}</h2>
      <p className="mt-2 min-h-16">{platform.description}</p>
      <label className="field-label mt-5" htmlFor={`key-${platform.id}`}>
        API-ключ
      </label>
      <div className="flex gap-2 mt-2">
        <input
          id={`key-${platform.id}`}
          className="input min-w-0"
          type={visible ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          maxLength={2000}
          placeholder={
            connection?.configured
              ? "Введіть новий ключ для заміни"
              : "Вставте API-ключ"
          }
          value={token}
          disabled={disabled || busy || !connection}
          onChange={(event) => setToken(event.target.value)}
        />
        <button
          type="button"
          className="icon-btn self-center"
          aria-label={
            visible
              ? `Приховати ключ ${platform.name}`
              : `Показати ключ ${platform.name}`
          }
          aria-pressed={visible}
          onClick={() => setVisible((value) => !value)}
        >
          {visible ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
      {error && (
        <div className="error-banner mt-3" role="alert">
          {error}
        </div>
      )}
      <div className="mt-4 flex items-center justify-between gap-3">
        <button
          className="btn-secondary"
          disabled={disabled || busy || !connection || !token.trim()}
        >
          {busy ? <Spinner /> : <KeyRound size={14} />} Зберегти
        </button>
        <span className="text-[10px] text-muted flex items-center gap-1">
          <LockKeyhole size={11} /> Зашифровано
        </span>
      </div>
      <div className="integration-note mt-4">
        Ключ зберігається на сервері. Перевірка API та пряма синхронізація цього
        конектора ще не підключені.
      </div>
    </form>
  );
}

export function Integrations({
  workspace,
  user,
}: {
  workspace: Workspace;
  user: User;
}) {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const scope = workspacePath(workspace.id, "/integration-credentials");
  useEffect(() => {
    const controller = new AbortController();
    setConnections([]);
    setError("");
    request<{ items: Connection[] }>(scope, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setConnections(data.items);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause.message);
      });
    return () => controller.abort();
  }, [scope, reload]);
  async function save(platform: Platform, token: string) {
    const result = await request<Connection>(
      scope,
      json("PUT", { platform, token }),
    );
    setConnections((items) =>
      items.map((item) => (item.platform === platform ? result : item)),
    );
  }
  const disabled = user.is_guest || !can(workspace, "settings:manage");
  return (
    <>
      <div className="section-kicker">ЄДИНА ЕКОСИСТЕМА</div>
      <h1 className="page-title mt-2">Ваші інтеграції</h1>
      <p className="text-muted text-sm mt-3">
        З’єднайте каталог із платформами, на яких продаєте.
      </p>
      <div className="hero-strip mt-6">
        <LockKeyhole size={23} className="text-brand shrink-0" />
        <div>
          <strong className="text-sm">Ключі належать вашому простору</strong>
          <p className="text-xs text-muted mt-1">
            {disabled
              ? "Зберігати та змінювати ключі може власник зареєстрованого простору."
              : "Ключі зашифровані в базі й не повертаються в браузер. Збереження ключа та перевірка зв’язку — окремі дії."}
          </p>
        </div>
      </div>
      {error && (
        <div className="error-banner mt-5" role="alert">
          {error}
          <button
            className="underline ml-3"
            onClick={() => setReload((value) => value + 1)}
          >
            Повторити
          </button>
        </div>
      )}
      <div className="integration-grid">
        <div
          className="panel integration-card"
          style={{ "--platform": "#ac91ff" } as CSSProperties}
        >
          <div className="flex items-center gap-3 mb-5">
            <span className="integration-symbol">P</span>
            <div>
              <h2>Prom.ua</h2>
              <p>Прямий API · імпорт та оновлення товарів</p>
            </div>
          </div>
          {can(workspace, "products:export") ? (
            <PromTokenSettings workspaceId={workspace.id} user={user} compact />
          ) : (
            <p>Ключем керує Boss; синхронізація доступна Boss і Manager.</p>
          )}
        </div>
        <div className="panel integration-card" style={{ "--platform": "#4285f4" } as CSSProperties}>
          <div className="flex items-center gap-3 mb-5">
            <span className="integration-symbol">G</span>
            <div><h2>Google Таблиці</h2><p>Синхронізація каталогу через аркуш</p></div>
          </div>
          <p className="mt-2">Налаштуйте таблицю в розділі «Налаштування простору».</p>
          <a href="#settings" className="btn-secondary mt-5 text-xs">Налаштувати Google Таблиці</a>
        </div>
        <div className="panel integration-card" style={{ "--platform": "#22c55e" } as CSSProperties}>
          <div className="flex items-center gap-3 mb-5">
            <span className="integration-symbol">X</span>
            <div><h2>Excel (.xlsx)</h2><p>Імпорт і експорт товарів</p></div>
          </div>
          <p className="mt-2">Завантажуйте й отримуйте повний каталог у форматі XLSX.</p>
          <button type="button" className="btn-secondary mt-5 text-xs" onClick={() => location.hash = "#products"}>Перейти до імпорту Excel</button>
        </div>
        <OpenRouterSettings
          key={workspace.id + ":openrouter"}
          workspace={workspace}
          user={user}
          variant="integration"
        />
        {platforms.map((platform) => (
          <CredentialCard
            key={platform.id}
            platform={platform}
            disabled={disabled}
            connection={connections.find(
              (item) => item.platform === platform.id,
            )}
            onSave={save}
          />
        ))}
      </div>
      <p className="mt-6 rounded-xl border border-cyan-300/40 bg-cyan-50 p-4 text-xs text-muted dark:bg-cyan-950/20">
        Поки що доступні не всі маркетплейси (зокрема Monomarket та інші ще підключаються),
        але ми активно працюємо та додаємо нові канали. Очікуйте та слідкуйте за оновленнями!
      </p>
    </>
  );
}
