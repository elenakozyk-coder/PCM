import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import toast from "react-hot-toast";
import { Spinner } from "./components";
import { Notice } from "./notices";
import { isWorkspaceOwner } from "./permissions";
import { deleteOpenRouterKey, saveOpenRouterConfig } from "./openrouterApi";
import { useOpenRouter } from "./OpenRouterContext";
import { AI_TONES, cleanOpenRouterKey, CURATED_OPENROUTER_MODELS, validModelId } from "./openRouterConfigService";
import {
  AI_ACTION_LABELS, AI_TELEMETRY_EVENT, AI_TELEMETRY_KEY, clearAITelemetry, fetchOpenRouterModels, isFreeSlug,
  readAITelemetry, translateOpenRouterError, verifyOpenRouterConnection,
} from "./openRouterService";
import { restrictedAction, usePermissions } from "./usePermissions";
import type { User, Workspace } from "./types";
import type { AIToneOfVoice, OpenRouterConfig, OpenRouterModelInfo } from "./types/openrouter";

function modelPrice(model: OpenRouterModelInfo) {
  if (model.isFree) return "Безкоштовна";
  if (model.promptPricePerMillion === null || model.completionPricePerMillion === null) return "Тариф обраної моделі";
  const format = new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 4 });
  return "Вхід " + format.format(model.promptPricePerMillion) + " $ / 1 млн токенів · вихід " + format.format(model.completionPricePerMillion) + " $ / 1 млн токенів";
}

export function OpenRouterSettings({ workspace, user, variant }: {
  workspace: Workspace;
  user: User;
  variant: "panel" | "integration";
}) {
  const ai = useOpenRouter();
  const { connection, serverStatus } = ai;
  const { config } = connection;
  const canUseAi = usePermissions(workspace).canEditContent;
  const canManage = !user.is_guest && isWorkspaceOwner(workspace) && serverStatus?.can_manage !== false;
  const [keyInput, setKeyInput] = useState<string | undefined>();
  const [showKey, setShowKey] = useState(false);
  const [customModel, setCustomModel] = useState(false);
  const [modelInput, setModelInput] = useState<string | undefined>();
  const [models, setModels] = useState(CURATED_OPENROUTER_MODELS);
  const [busy, setBusy] = useState<"verify" | "models" | "delete" | null>(null);
  const active = useRef<AbortController | null>(null);
  const serverWrites = useRef(Promise.resolve());
  const [notice, setNotice] = useState("");
  const [logs, setLogs] = useState(() => readAITelemetry(connection.scope));
  const selected = models.find((item) => item.id === config.selectedModel);
  const manualModel = customModel || !selected;

  useEffect(() => {
    const read = () => setLogs(readAITelemetry(connection.scope));
    const onStorage = (event: StorageEvent) => { if (!event.key || event.key === AI_TELEMETRY_KEY) read(); };
    window.addEventListener(AI_TELEMETRY_EVENT, read);
    window.addEventListener("storage", onStorage);
    return () => {
      active.current?.abort();
      window.removeEventListener(AI_TELEMETRY_EVENT, read);
      window.removeEventListener("storage", onStorage);
    };
  }, [connection.scope]);

  function saveServer(update: { token?: string; model?: string }) {
    if (!canManage) return;
    serverWrites.current = serverWrites.current.then(async () => {
      try {
        ai.setServerStatus(await saveOpenRouterConfig(workspace.id, update));
      } catch (cause) {
        if (update.token) setNotice("Ключ збережено в цьому браузері. Не вдалося зберегти його для робочого простору.");
        else setNotice(cause instanceof Error ? cause.message : "Не вдалося оновити модель робочого простору.");
      }
    });
  }

  function saveKey() {
    if (!canUseAi || keyInput === undefined) return true;
    const token = cleanOpenRouterKey(keyInput);
    if (!token) {
      if (keyInput.trim()) setNotice("Перевірте ключ OpenRouter. У ключі не допускаються пробіли та службові символи.");
      setKeyInput(undefined);
      return !keyInput.trim();
    }
    setNotice("");
    setKeyInput(undefined);
    if (token === config.apiKey) return true;
    const next = ai.saveConfig({ apiKey: token });
    saveServer({ token, model: next.selectedModel });
    return true;
  }

  function saveModel(value: string) {
    const model = value.trim();
    if (!validModelId(model)) {
      setNotice("Введіть ідентифікатор у форматі «постачальник/модель».");
      return false;
    }
    if (connection.freeOnly && !config.apiKey && !isFreeSlug(model)) {
      setNotice("Для серверного ключа доступні безкоштовні моделі. Платну модель можна перевірити зі своїм ключем.");
      return false;
    }
    setNotice("");
    if (model !== config.selectedModel) {
      ai.saveConfig({ selectedModel: model });
      saveServer({ model });
    }
    return true;
  }

  async function verify() {
    if (active.current || !canUseAi || !saveKey()) return;
    if (manualModel && modelInput?.trim() && !saveModel(modelInput)) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy("verify");
    setNotice("");
    const verifying = ai.getConnection();
    const keepVerification = (updates: Partial<OpenRouterConfig>) => {
      const current = ai.getConnection().config;
      if (!controller.signal.aborted && current.apiKey === verifying.config.apiKey && current.selectedModel === verifying.config.selectedModel)
        ai.saveConfig({ selectedModel: verifying.config.selectedModel, ...updates });
    };
    try {
      const result = await verifyOpenRouterConnection(verifying, controller.signal);
      keepVerification({
        lastVerifiedAt: new Date().toISOString(), lastVerificationStatus: "verified",
        lastVerificationMessage: result.message, accountCreditsInfo: result.credits,
      });
      toast.success(result.message);
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = translateOpenRouterError(error);
      keepVerification({
        lastVerifiedAt: new Date().toISOString(), lastVerificationStatus: "failed",
        lastVerificationMessage: message, accountCreditsInfo: null,
      });
      toast.error(message);
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  async function refresh() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy("models");
    setNotice("");
    try {
      const available = await fetchOpenRouterModels(controller.signal);
      setModels(available.map((model) => ({
        ...model, recommendedFor: CURATED_OPENROUTER_MODELS.find((entry) => entry.id === model.id)?.recommendedFor || "",
      })));
      toast.success("Список моделей OpenRouter оновлено");
    } catch (error) {
      if (!controller.signal.aborted) setNotice(translateOpenRouterError(error));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  async function removeKey() {
    if (busy || !canUseAi) return;
    setBusy("delete");
    setNotice("");
    try {
      await serverWrites.current;
      if (canManage && serverStatus?.source === "workspace") ai.setServerStatus(await deleteOpenRouterKey(workspace.id));
      ai.saveConfig({ apiKey: "", lastVerificationStatus: "unverified", lastVerificationMessage: null, lastVerifiedAt: null, accountCreditsInfo: null });
      setKeyInput(undefined);
      toast.success("Ключ OpenRouter видалено");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не вдалося видалити ключ OpenRouter.");
    } finally {
      setBusy(null);
    }
  }

  const credits = config.accountCreditsInfo;
  const locked = !!busy || !canUseAi;
  return <section id="openrouter-settings" className={"min-w-0 space-y-4 " + (variant === "integration" ? "panel integration-card" : "panel p-4 sm:p-5")} aria-label="Інтеграція OpenRouter">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-base font-semibold"><Sparkles size={18} className="text-brand" /> OpenRouter</h2>
      <span className="chip text-xs">{ai.loading ? "Перевіряємо налаштування…" :
        config.lastVerificationStatus === "verified" && ai.ready ? "Генерацію перевірено" :
        ai.ready ? "Ключ підключено" : "Потрібен API-ключ"}</span>
    </div>
    <label className="field-label min-w-0">API-ключ OpenRouter
      <span className="flex min-w-0 gap-2">
        <input className="input min-w-0" type={showKey ? "text" : "password"} aria-label="API-ключ OpenRouter"
          autoComplete="off" spellCheck={false} maxLength={2000} disabled={locked}
          placeholder={serverStatus?.configured ? "Ключ збережено в робочому просторі" : "sk-or-v1-…"}
          value={keyInput ?? config.apiKey} onChange={(event) => setKeyInput(event.target.value)} onBlur={saveKey}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} />
        <button type="button" className="btn-secondary shrink-0 px-2" onClick={() => setShowKey(!showKey)} disabled={locked || !(keyInput ?? config.apiKey)}
          aria-label={showKey ? "Приховати ключ OpenRouter" : "Показати ключ OpenRouter"}>{showKey ? <EyeOff size={16} /> : <Eye size={16} />}</button>
      </span>
    </label>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="field-label min-w-0">Модель OpenRouter
        <select className="input min-w-0" aria-label="Модель OpenRouter" disabled={locked} value={manualModel ? "custom" : config.selectedModel} onChange={(event) => {
          const value = event.target.value;
          setCustomModel(value === "custom");
          if (value !== "custom") { setModelInput(undefined); saveModel(value); }
        }}>
          {models.map((model) => <option key={model.id} value={model.id}
            disabled={connection.freeOnly && !config.apiKey && !model.isFree}>{model.name}{model.isFree ? " · безкоштовна" : ""}</option>)}
          <option value="custom">Власний ідентифікатор моделі</option>
        </select>
      </label>
      <label className="field-label min-w-0">Тон опису
        <select className="input min-w-0" aria-label="Тон опису" disabled={locked} value={config.toneOfVoice}
          onChange={(event) => ai.saveConfig({ toneOfVoice: event.target.value as AIToneOfVoice })}>
          {Object.entries(AI_TONES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
    </div>
    {manualModel && <label className="field-label">Ідентифікатор моделі OpenRouter
      <input className="input" disabled={locked} spellCheck={false} maxLength={150}
        value={modelInput ?? (customModel && selected ? "" : config.selectedModel)}
        placeholder="vendor/model" onChange={(event) => setModelInput(event.target.value)}
        onBlur={() => { if (modelInput) saveModel(modelInput); }}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} />
    </label>}
    {selected && <p className="text-xs text-muted">{modelPrice(selected)}{selected.recommendedFor && " · " + selected.recommendedFor}</p>}
    <fieldset className="grid gap-2 text-sm" disabled={locked}>
      <label className="flex items-start gap-2"><input className="mt-1" type="checkbox" checked={config.enableAutoFallback}
        onChange={(event) => ai.saveConfig({ enableAutoFallback: event.target.checked })} />Автоматично перемикатися на резервну модель при збої або ліміті</label>
      <label className="flex items-start gap-2"><input className="mt-1" type="checkbox" checked={config.includeHtmlFormattingInDescription}
        onChange={(event) => ai.saveConfig({ includeHtmlFormattingInDescription: event.target.checked })} />Форматувати описи як HTML</label>
      <label className="flex items-start gap-2"><input className="mt-1" type="checkbox" checked={config.autoGenerateSearchTags}
        onChange={(event) => ai.saveConfig({ autoGenerateSearchTags: event.target.checked })} />Генерувати пошукові теги</label>
    </fieldset>
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <button className="btn-primary max-w-full whitespace-normal text-left" type="button" disabled={locked || ai.loading} title={!canUseAi ? restrictedAction : undefined} onClick={() => void verify()}>
        {busy === "verify" ? <Spinner /> : <Sparkles className="shrink-0" size={16} />} Перевірити з’єднання та генерацію
      </button>
      <button className="btn-secondary max-w-full whitespace-normal text-left" type="button" disabled={!!busy} onClick={() => void refresh()}>
        {busy === "models" ? <Spinner /> : <RefreshCw className="shrink-0" size={15} />} Оновити список моделей з OpenRouter
      </button>
      {(config.apiKey || canManage && serverStatus?.configured) && <button className="btn-secondary" type="button" disabled={locked}
        aria-label="Видалити ключ OpenRouter" onClick={() => void removeKey()}><Trash2 size={15} /></button>}
    </div>
    {notice && <Notice severity="warning">{notice}</Notice>}
    {config.lastVerificationMessage && <p role="status" className={"break-words text-sm " + (config.lastVerificationStatus === "verified" ? "text-brand" : "text-red-600")}>{config.lastVerificationMessage}</p>}
    {credits && <p className="text-xs text-muted">
      {credits.isFreeTier ? "Безкоштовний тариф" : "Ключ перевірено"}
      {credits.usage !== undefined && " · Використано " + credits.usage.toLocaleString("uk-UA") + " $"}
      {typeof credits.limit === "number" && " з " + credits.limit.toLocaleString("uk-UA") + " $"}
    </p>}
    {canUseAi && <details className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
      <summary className="cursor-pointer text-sm font-semibold">AI Журнал та діагностика ({Math.min(logs.length, 20)})</summary>
      <div className="mt-3 space-y-2">
        <button className="btn-secondary text-xs" type="button" disabled={!logs.length} onClick={() => clearAITelemetry(connection.scope)}>Очистити журнал</button>
        {!logs.length && <p className="text-xs text-muted">Запитів до OpenRouter ще немає.</p>}
        {logs.slice(0, 20).map((entry) => <div className="rounded-lg bg-slate-50 p-2 text-xs break-words dark:bg-slate-800" key={entry.id}>
          <p><strong>{AI_ACTION_LABELS[entry.action]}</strong> · {new Date(entry.timestamp).toLocaleString("uk-UA")}{entry.productSku && " · " + entry.productSku}</p>
          <p>{entry.requestedModel}{entry.actualModelUsed && " → " + entry.actualModelUsed} · {entry.latencyMs} мс
            {entry.tokensTotal !== undefined && " · Токенів: " + entry.tokensTotal}
            {entry.httpStatus !== undefined && " · HTTP " + entry.httpStatus} · {entry.transport === "proxy" ? "Проксі PCM" : "Прямий запит"}
          </p>
          <p className={entry.status === "error" ? "text-red-600" : "text-brand"}>{entry.status === "fallback_success" ? "Резервна модель: " : ""}{entry.summary}</p>
          {entry.errorMessage && entry.errorMessage !== entry.summary && <p className="text-muted">Відповідь OpenRouter: {entry.errorMessage}</p>}
        </div>)}
      </div>
    </details>}
  </section>;
}
