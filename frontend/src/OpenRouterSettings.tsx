import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import {
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import toast from "react-hot-toast";
import { Spinner } from "./components";
import { showError } from "./notices";
import { can } from "./permissions";
import {
  OPENROUTER_PRESET_MODELS,
  deleteOpenRouterKey,
  getOpenRouterStatus,
  saveOpenRouterConfig,
  testOpenRouterKey,
  type OpenRouterStatus,
} from "./openrouterApi";
import type { User, Workspace } from "./types";

export function OpenRouterSettings({
  workspace,
  user,
  variant = "panel",
}: {
  workspace: Workspace;
  user: User;
  variant?: "integration" | "panel";
}) {
  const [status, setStatus] = useState<OpenRouterStatus | null>(null);
  const [token, setToken] = useState("");
  const [model, setModel] = useState("openrouter/free");
  const [customModel, setCustomModel] = useState("");
  const [visible, setVisible] = useState(false);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<"" | "save" | "test" | "delete">("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const lock = useRef(false);
  const inputId = useId();
  const modelId = useId();

  function syncModelState(nextModel: string) {
    const isPreset = OPENROUTER_PRESET_MODELS.some(
      (item) => item.id === nextModel,
    );
    if (isPreset) {
      setModel(nextModel);
      setCustomModel("");
    } else {
      setModel("__custom__");
      setCustomModel(nextModel);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    getOpenRouterStatus(workspace.id, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setStatus(next);
        syncModelState(next.model);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError((cause as Error).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [workspace.id, reload]);

  const canManage =
    !user.is_guest &&
    can(workspace, "settings:manage") &&
    (status ? status.can_manage : true);

  const effectiveModel = (model === "__custom__" ? customModel : model).trim();
  const hasModelChange =
    Boolean(status && effectiveModel && effectiveModel !== status.model);
  const canSave =
    canManage &&
    !loading &&
    !action &&
    (Boolean(token.trim()) ||
      (hasModelChange && Boolean(status?.configured || status?.source === "server")));
  const canTest =
    canManage &&
    !loading &&
    !action &&
    Boolean(status && (status.configured || status.source === "server"));

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    if (lock.current || !canSave) return;
    lock.current = true;
    setAction("save");
    setError("");
    try {
      const next = await saveOpenRouterConfig(workspace.id, {
        token: token.trim() || undefined,
        model: effectiveModel || undefined,
      });
      setStatus(next);
      setToken("");
      toast.success(
        token.trim()
          ? "API-ключ OpenRouter збережено"
          : "Налаштування OpenRouter оновлено",
      );
      window.dispatchEvent(new CustomEvent("catalog-updated"));
    } catch (cause) {
      setError((cause as Error).message);
      showError(cause);
    } finally {
      lock.current = false;
      setAction("");
    }
  }

  async function handleTest() {
    if (lock.current || !canTest) return;
    lock.current = true;
    setAction("test");
    setError("");
    try {
      const result = await testOpenRouterKey(workspace.id);
      toast.success(result.message);
      setStatus((prev) => (prev ? { ...prev, verified: result.verified } : prev));
    } catch (cause) {
      setError((cause as Error).message);
      showError(cause);
    } finally {
      lock.current = false;
      setAction("");
    }
  }

  async function handleDelete() {
    if (lock.current || !canManage || !status?.configured) return;
    lock.current = true;
    setAction("delete");
    setError("");
    try {
      const next = await deleteOpenRouterKey(workspace.id);
      setStatus(next);
      syncModelState(next.model);
      setToken("");
      toast.success("Ключ OpenRouter цього простору видалено");
      window.dispatchEvent(new CustomEvent("catalog-updated"));
    } catch (cause) {
      setError((cause as Error).message);
      showError(cause);
    } finally {
      lock.current = false;
      setAction("");
    }
  }

  const statusText = loading
    ? "Завантаження…"
    : status?.configured
      ? status.verified
        ? "Підключено та перевірено"
        : "Ключ збережено"
      : status?.source === "server"
        ? "Серверний ключ"
        : "Не підключено";

  const isConnected = Boolean(
    status && (status.configured || status.source === "server"),
  );

  return (
    <form
      onSubmit={handleSave}
      className={
        variant === "integration"
          ? "panel integration-card"
          : "panel p-6 space-y-4"
      }
      aria-label="Інтеграція OpenRouter"
      style={{ "--platform": "#a78bfa" } as CSSProperties}
    >
      <div className="flex justify-between gap-3 items-center mb-4">
        {variant === "integration" ? (
          <span className="integration-symbol" aria-hidden="true">
            OR
          </span>
        ) : (
          <h2 className="font-semibold flex items-center gap-2">
            <Sparkles size={18} className="text-brand" /> OpenRouter AI
          </h2>
        )}
        <span
          className={`connection-status ${isConnected ? "connected" : ""}`}
        >
          {loading ? (
            <Spinner />
          ) : isConnected ? (
            <CheckCircle2 size={13} />
          ) : (
            <XCircle size={13} />
          )}
          {statusText}
        </span>
      </div>

      {variant === "integration" && <h2>OpenRouter API</h2>}
      <p className={variant === "integration" ? "mt-2" : "text-sm text-muted leading-6"}>
        Власний API-ключ OpenRouter для розпізнавання фото та генерації карток
        товарів. Коли ключ збережено, простір автоматично використовує OpenRouter.
      </p>

      <div className="mt-4 space-y-3">
        <div>
          <div className="flex items-center justify-between gap-2">
            <label className="field-label" htmlFor={inputId}>
              API-ключ OpenRouter
            </label>
            <a
              href="https://openrouter.ai/keys"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[11px] text-brand hover:underline inline-flex items-center gap-1"
            >
              Отримати ключ <ExternalLink size={11} />
            </a>
          </div>
          <div className="flex gap-2 mt-1.5">
            <input
              id={inputId}
              className="input min-w-0"
              type={visible ? "text" : "password"}
              autoComplete="new-password"
              spellCheck={false}
              maxLength={2000}
              placeholder={
                status?.configured
                  ? "Ключ збережено · введіть новий для заміни"
                  : "sk-or-v1-..."
              }
              value={token}
              disabled={!canManage || loading || Boolean(action)}
              onChange={(event) => setToken(event.target.value)}
            />
            <button
              type="button"
              className="icon-btn self-center"
              aria-label={
                visible
                  ? "Приховати ключ OpenRouter"
                  : "Показати ключ OpenRouter"
              }
              aria-pressed={visible}
              onClick={() => setVisible((value) => !value)}
            >
              {visible ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>

        <div>
          <label className="field-label" htmlFor={modelId}>
            Модель OpenRouter (Vision + JSON)
          </label>
          <select
            id={modelId}
            className="input mt-1.5"
            value={model}
            disabled={!canManage || loading || Boolean(action)}
            onChange={(event) => setModel(event.target.value)}
          >
            {OPENROUTER_PRESET_MODELS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
            <option value="__custom__">Інша модель OpenRouter…</option>
          </select>
          {model === "__custom__" && (
            <input
              className="input mt-2"
              type="text"
              spellCheck={false}
              maxLength={150}
              placeholder="Наприклад: google/gemini-2.5-flash"
              aria-label="Ідентифікатор моделі OpenRouter"
              value={customModel}
              disabled={!canManage || loading || Boolean(action)}
              onChange={(event) => setCustomModel(event.target.value)}
            />
          )}
        </div>
      </div>

      {error && (
        <div className="error-banner mt-3" role="alert">
          {error}
          {!status && !loading && (
            <button
              type="button"
              className="underline ml-2"
              onClick={() => setReload((value) => value + 1)}
            >
              Повторити
            </button>
          )}
        </div>
      )}

      {!canManage && (
        <p className="text-xs text-muted mt-3">
          {user.is_guest
            ? "Для збереження API-ключа OpenRouter увійдіть у зареєстрований акаунт."
            : "Керувати ключем OpenRouter може лише власник простору."}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            className="btn-primary text-xs"
            disabled={!canSave}
          >
            {action === "save" ? <Spinner /> : <KeyRound size={14} />}
            Зберегти
          </button>
          <button
            type="button"
            className="btn-secondary text-xs"
            disabled={!canTest}
            onClick={() => void handleTest()}
          >
            {action === "test" && <Spinner />}
            Перевірити ключ
          </button>
          {status?.configured && canManage && (
            <button
              type="button"
              className="btn-secondary text-xs text-red-600 dark:text-red-400"
              disabled={Boolean(action)}
              onClick={() => void handleDelete()}
              aria-label="Видалити ключ OpenRouter"
            >
              {action === "delete" ? <Spinner /> : <Trash2 size={14} />}
              Видалити
            </button>
          )}
        </div>
        <span className="text-[10px] text-muted flex items-center gap-1">
          <LockKeyhole size={11} /> AES-256
        </span>
      </div>

      <div className="integration-note mt-3">
        Ключ шифрується на сервері та ніколи не повертається у браузер. Кнопка
        «Перевірити ключ» виконує реальний запит до OpenRouter `/api/v1/key`.
      </div>
    </form>
  );
}
