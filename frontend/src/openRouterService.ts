import { authorizedHeaders } from "./api";
import { validModelId } from "./openRouterConfigService";
import type {
  AIActionType, AIPrompt, AITelemetryLogEntry, CompletionMetadata,
  OpenRouterConnection, OpenRouterCredits, OpenRouterModelInfo,
} from "./types/openrouter";

export const OPENROUTER_PROXY = "/api/ai/openrouter";
export const OPENROUTER_API = "https://openrouter.ai/api/v1";
export const AI_TELEMETRY_KEY = "pcm_ai_telemetry_logs_v1";
export const AI_TELEMETRY_EVENT = "pcm:openrouter-telemetry";
export const missingKeyMessage = "API-ключ OpenRouter не вказано. Додайте ключ у розділі «Налаштування → Інтеграції та API».";

export const AI_ACTION_LABELS: Record<AIActionType, string> = {
  test_connection: "Перевірка з’єднання",
  full_product_autofill: "Автозаповнення картки",
  generate_titles: "Варіанти назви",
  generate_description: "Генерація опису",
  categorize_product: "Категорія та бренд",
  autofill_attributes: "Заповнення характеристик",
  optimize_marketplaces: "Оптимізація пропозицій",
  fix_validation_issues: "Виправлення помилок",
  translate_to_ukrainian: "Переклад українською",
  describe_images: "Підписи й теги фото",
  batch_enrich_product: "Масове автозаповнення",
  generate_from_photo: "Генерація з фото",
  catalog_assistant: "Запит до помічника",
};

export class AIError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status?: number,
    public readonly providerMessage?: string,
  ) {
    super(message);
    this.name = "AIError";
  }
}

export function translateOpenRouterError(cause: unknown): string {
  if (cause instanceof AIError) return cause.message;
  const details = object(cause);
  const status = typeof cause === "number" ? cause : details.status ?? details.code;
  if (details.name === "TimeoutError" || details.name === "AbortError" || status === 408)
    return "Час очікування відповіді від ШІ вичерпано (45 с). Спробуйте швидшу модель або зменште обсяг запиту.";
  switch (status) {
    case 400: return "OpenRouter відхилив параметри запиту (400). Виберіть іншу модель або увімкніть резервні моделі.";
    case 401: return "OpenRouter відхилив API-ключ (401). Перевірте ключ у налаштуваннях і повторіть перевірку з’єднання.";
    case 402: return "Недостатньо коштів або вичерпано ліміт ключа OpenRouter (402). Поповніть баланс або оберіть безкоштовну модель.";
    case 403: return "Доступ заборонено (403). Перевірте права в PCM та обмеження ключа OpenRouter.";
    case 404: return "Обрана модель недоступна на OpenRouter (404). Оновіть список моделей або оберіть «OpenRouter · автовибір».";
    case 409: return "Налаштування ключа змінилися (409). Оновіть сторінку або повторно збережіть ключ OpenRouter.";
    case 429: return "Перевищено ліміт запитів OpenRouter (429). Зачекайте або увімкніть автоматичне перемикання моделей.";
    case 500: case 502: case 503: case 504:
      return `OpenRouter або постачальник моделі тимчасово недоступний (${status}). Повторіть запит або виберіть резервну модель.`;
    default:
      return "Не вдалося зв’язатися з OpenRouter. Перевірте мережу та повторіть запит.";
  }
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function positiveNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function readAITelemetry(scope: string): AITelemetryLogEntry[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(AI_TELEMETRY_KEY) || "{}");
    const entries = object(value)[scope];
    return Array.isArray(entries) ? entries : [];
  } catch {
    return [];
  }
}

function writeAITelemetry(scope: string, entries: AITelemetryLogEntry[]) {
  try {
    let stored: unknown;
    try { stored = JSON.parse(localStorage.getItem(AI_TELEMETRY_KEY) || "{}"); }
    catch { stored = {}; }
    localStorage.setItem(AI_TELEMETRY_KEY, JSON.stringify({ ...object(stored), [scope]: entries.slice(0, 50) }));
    window.dispatchEvent(new Event(AI_TELEMETRY_EVENT));
  } catch {
    // Storage restrictions should not interrupt a completion.
  }
}

export function clearAITelemetry(scope: string) {
  writeAITelemetry(scope, []);
}

function logAttempt(connection: OpenRouterConnection, log: Omit<AITelemetryLogEntry, "id" | "timestamp">) {
  writeAITelemetry(connection.scope, [{
    id: globalThis.crypto.randomUUID(),
    timestamp: new Date().toISOString(), ...log,
  }, ...readAITelemetry(connection.scope)]);
}

function safeErrorText(value: unknown, key: string) {
  if (typeof value !== "string") return undefined;
  const redacted = key ? value.replaceAll(key, "[приховано]") : value;
  return redacted.replace(/\bsk-[\w-]+\b/gi, "[приховано]").replace(/[\u0000-\u001f]/g, " ").slice(0, 400);
}

const unavailable = new Set([404, 405, 501, 503]);
const retryable = new Set([0, 400, 404, 408, 429, 500, 502, 503, 504]);
type Transport = "proxy" | "direct";
type CompletionBody = {
  model: string;
  messages: [
    { role: "system"; content: string },
    { role: "user"; content: string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> },
  ];
  temperature: number;
  max_tokens: number;
};

function proxyUrl(workspaceId: string) {
  return OPENROUTER_PROXY + "?" + new URLSearchParams({ workspace_id: workspaceId });
}

export async function getOpenRouterProxyStatus(workspaceId: string, signal: AbortSignal) {
  const response = await fetch(proxyUrl(workspaceId), {
    credentials: "same-origin", headers: authorizedHeaders(), signal,
  });
  if (!response.ok) return false;
  return object(await response.json()).enabled === true;
}

function upstreamHeaders(key: string) {
  return {
    Authorization: "Bearer " + key,
    "HTTP-Referer": typeof window !== "undefined" ? window.location.origin : "https://pcm-production.up.railway.app",
    "X-Title": "PCM - Product Content Manager",
  };
}

function providerError(status: number, payload: Record<string, unknown>, key: string) {
  const embedded = object(payload.error);
  const providerStatus = Number(embedded.code) || status;
  return new AIError(
    "OPENROUTER_HTTP", translateOpenRouterError(providerStatus), providerStatus,
    safeErrorText(embedded.message, key),
  );
}

type TransportResult = { payload: Record<string, unknown>; transport: Transport; status: number };

async function transportRequest(
  connection: OpenRouterConnection,
  body: CompletionBody | null,
  signal: AbortSignal,
  onTransport: (transport: Transport) => void,
): Promise<TransportResult> {
  const key = connection.config.apiKey;
  if (!key && !connection.serverConfigured) throw new AIError("MISSING_API_KEY", missingKeyMessage);
  if (connection.proxyEnabled || (!key && connection.serverConfigured)) {
    onTransport("proxy");
    let response: Response | undefined;
    try {
      const headers = authorizedHeaders({ "Content-Type": "application/json" });
      if (key) headers.set("X-OpenRouter-Key", key);
      headers.set("X-OpenRouter-Model", body?.model || connection.config.selectedModel);
      response = await fetch(proxyUrl(connection.workspaceId), {
        method: "POST", headers, credentials: "same-origin", redirect: "error", signal,
        body: JSON.stringify(body ? { operation: "completion", completion: body } : { operation: "key" }),
      });
    } catch (cause) {
      if (signal.aborted || !key) throw cause;
    }
    if (response) {
      const payload = object(await response.json().catch(() => null));
      signal.throwIfAborted();
      if (payload.origin === "openrouter") {
        if (!response.ok || payload.error) throw providerError(response.status, payload, key);
        return { payload, transport: "proxy", status: response.status };
      }
      if (!(key && (unavailable.has(response.status) || response.ok))) {
        const code = response.ok ? 503 : response.status;
        const message = code === 503 || code === 404
          ? "Проксі OpenRouter недоступний. Додайте ключ у цьому браузері або повторіть запит пізніше."
          : translateOpenRouterError(code);
        throw new AIError("PCM_OPENROUTER_PROXY", message, code, safeErrorText(payload.message, key));
      }
    }
  }
  if (!key) throw new AIError("MISSING_API_KEY", missingKeyMessage);
  onTransport("direct");
  const response = await fetch(OPENROUTER_API + (body ? "/chat/completions" : "/key"), {
    method: body ? "POST" : "GET", credentials: "omit", redirect: "error", signal,
    headers: body ? { ...upstreamHeaders(key), "Content-Type": "application/json" } : upstreamHeaders(key),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = object(await response.json().catch(() => null));
  signal.throwIfAborted();
  if (!response.ok || payload.error) throw providerError(response.status, payload, key);
  return { payload, transport: "direct", status: response.status };
}

function timeoutSignal(signal?: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException("", "TimeoutError")), 45000);
  return {
    signal: controller.signal,
    clear() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    },
  };
}

type CompletionInput<T> = AIPrompt & {
  connection: OpenRouterConnection;
  action: AIActionType;
  product?: { sku: string; title: string };
  signal?: AbortSignal;
  maxTokens?: number;
  imageUrl?: string;
  parse: (content: string) => T;
  onModel?: (model: string) => void;
};

export function candidateModels(connection: OpenRouterConnection, withPhoto = false) {
  const { config } = connection;
  const first = connection.freeOnly && !config.apiKey && !isFreeSlug(config.selectedModel) ? "openrouter/free" : config.selectedModel;
  const queue = [first, ...(config.enableAutoFallback ? config.fallbackModels : [])];
  const allowed = [...new Set(queue)].filter((model) =>
    (!connection.freeOnly || !!config.apiKey || isFreeSlug(model)) &&
    (!withPhoto || !["deepseek/deepseek-chat", "qwen/qwen-2.5-72b-instruct"].includes(model)),
  );
  return allowed;
}

export function isFreeSlug(model: string) {
  return model === "openrouter/free" || model.endsWith(":free");
}

export function completionText(payload: Record<string, unknown>) {
  const choice = object(Array.isArray(payload.choices) ? payload.choices[0] : undefined);
  if (choice.error) throw providerError(502, { error: choice.error }, "");
  const content = object(choice.message).content;
  return (typeof content === "string" ? content : Array.isArray(content) ?
    content.map((part) => object(part).text || "").join("") : "").trim();
}

export async function executeOpenRouterCompletion<T>(params: CompletionInput<T>): Promise<{ value: T } & CompletionMetadata> {
  const { connection, signal, action, product } = params;
  const { config } = connection;
  if (!config.apiKey && !connection.serverConfigured) throw new AIError("MISSING_API_KEY", missingKeyMessage);
  let lastError: AIError = new AIError("OPENROUTER_MODEL", "Немає доступної моделі OpenRouter для цього запиту. Змініть модель в налаштуваннях.");
  for (const [index, model] of candidateModels(connection, !!params.imageUrl).entries()) {
    signal?.throwIfAborted();
    const started = performance.now();
    const deadline = timeoutSignal(signal);
    let transport: Transport = connection.proxyEnabled ? "proxy" : "direct";
    let usedModel = model;
    let responseStatus: number | undefined;
    const common = {
      action, requestedModel: config.selectedModel,
      productSku: product?.sku, productTitle: product?.title?.slice(0, 120),
    };
    try {
      params.onModel?.(model);
      const { payload, status } = await transportRequest(connection, {
        model,
        messages: [
          { role: "system", content: params.systemPrompt },
          { role: "user", content: params.imageUrl ? [
            { type: "text", text: params.userPrompt },
            { type: "image_url", image_url: { url: params.imageUrl } },
          ] : params.userPrompt },
        ],
        temperature: action === "test_connection" ? 0 : config.temperature,
        max_tokens: params.maxTokens ?? config.maxTokens,
      }, deadline.signal, (value) => { transport = value; });
      signal?.throwIfAborted();
      responseStatus = status;
      usedModel = typeof payload.model === "string" ? payload.model : model;
      const text = completionText(payload);
      if (!text) throw new AIError("OPENROUTER_EMPTY", "Модель OpenRouter повернула порожню відповідь. Виберіть іншу модель або збільште ліміт токенів.");
      let value: T;
      try {
        value = params.parse(text);
      } catch (cause) {
        throw new AIError("OPENROUTER_FORMAT", cause instanceof Error ? cause.message : "OpenRouter повернув некоректні дані.");
      }
      const usage = object(payload.usage);
      const prompt = positiveNumber(usage.prompt_tokens) ?? 0;
      const completion = positiveNumber(usage.completion_tokens) ?? 0;
      const total = positiveNumber(usage.total_tokens) ?? prompt + completion;
      const latencyMs = Math.round(performance.now() - started);
      logAttempt(connection, {
        ...common, actualModelUsed: usedModel, transport, httpStatus: status,
        status: index || model !== config.selectedModel ? "fallback_success" : "success",
        latencyMs, tokensTotal: total, summary: "Відповідь отримано",
      });
      return { value, modelUsed: usedModel, latencyMs, tokensUsed: total ? { prompt, completion, total } : undefined };
    } catch (cause) {
      if (signal?.aborted) throw signal.reason;
      lastError = cause instanceof AIError ? cause : new AIError(
        "OPENROUTER_TRANSPORT",
        translateOpenRouterError(deadline.signal.aborted ? deadline.signal.reason : cause),
        deadline.signal.aborted ? 408 : 0,
      );
      logAttempt(connection, {
        ...common, actualModelUsed: usedModel, transport,
        status: "error", httpStatus: lastError.status || responseStatus,
        latencyMs: Math.round(performance.now() - started),
        errorMessage: lastError.providerMessage || lastError.message, summary: lastError.message,
      });
      if (lastError.status !== undefined && !retryable.has(lastError.status)) throw lastError;
    } finally {
      deadline.clear();
    }
  }
  throw lastError;
}

export async function verifyOpenRouterConnection(connection: OpenRouterConnection, signal?: AbortSignal) {
  const started = performance.now();
  const deadline = timeoutSignal(signal);
  let transport: Transport = connection.proxyEnabled ? "proxy" : "direct";
  let credits: OpenRouterCredits;
  try {
    const { payload, status } = await transportRequest(connection, null, deadline.signal, (value) => { transport = value; });
    const data = object(payload.data);
    if (!Object.keys(data).length) throw new AIError("OPENROUTER_KEY_RESPONSE", "OpenRouter не повернув дані про ключ.");
    credits = {
      label: typeof data.label === "string" ? safeErrorText(data.label, connection.config.apiKey) : undefined,
      usage: positiveNumber(data.usage),
      limit: data.limit === null ? null : positiveNumber(data.limit),
      isFreeTier: typeof data.is_free_tier === "boolean" ? data.is_free_tier : undefined,
    };
    logAttempt(connection, {
      action: "test_connection", requestedModel: connection.config.selectedModel,
      actualModelUsed: "", status: "success", transport, httpStatus: status,
      latencyMs: Math.round(performance.now() - started), summary: "Ключ і дані про баланс підтверджено",
    });
  } catch (cause) {
    if (signal?.aborted) throw signal.reason;
    const error = cause instanceof AIError ? cause : new AIError("OPENROUTER_AUTH", translateOpenRouterError(deadline.signal.reason ?? cause));
    logAttempt(connection, {
      action: "test_connection", requestedModel: connection.config.selectedModel,
      actualModelUsed: "", status: "error", transport, httpStatus: error.status,
      latencyMs: Math.round(performance.now() - started),
      errorMessage: error.providerMessage || error.message, summary: error.message,
    });
    throw error;
  } finally {
    deadline.clear();
  }
  const { modelUsed, latencyMs } = await executeOpenRouterCompletion({
    connection, action: "test_connection", signal, maxTokens: 20,
    systemPrompt: "Ти перевіряєш доступність генерації. Поверни лише видимий текст.",
    userPrompt: "Відповідай одним словом українською: Готово",
    parse: (text) => text,
  });
  return { credits, modelUsed, latencyMs, message: `OpenRouter підтвердив з’єднання та генерацію! Модель: ${modelUsed} · Затримка: ${latencyMs} мс` };
}

export async function fetchOpenRouterModels(signal?: AbortSignal): Promise<OpenRouterModelInfo[]> {
  const deadline = timeoutSignal(signal);
  try {
    const response = await fetch(OPENROUTER_API + "/models", { credentials: "omit", signal: deadline.signal });
    if (!response.ok) throw providerError(response.status, {}, "");
    const { data } = object(await response.json());
    if (!Array.isArray(data)) throw new AIError("OPENROUTER_MODELS", "OpenRouter не повернув список моделей.");
    return data.map(object).filter((model) => validModelId(model.id)).map((model) => {
      const pricing = object(model.pricing);
      function price(value: unknown) {
        const amount = typeof value === "string" && value.trim() ? Number(value) : value;
        return (positiveNumber(amount) ?? -1) < 0 ? null : Number(amount) * 1e6;
      }
      const promptPricePerMillion = price(pricing.prompt);
      const completionPricePerMillion = price(pricing.completion);
      return {
        id: model.id as string, name: typeof model.name === "string" ? model.name : model.id as string,
        contextLength: positiveNumber(model.context_length) ?? 0,
        promptPricePerMillion, completionPricePerMillion,
        isFree: promptPricePerMillion === 0 && completionPricePerMillion === 0,
        recommendedFor: "",
      };
    });
  } finally {
    deadline.clear();
  }
}
