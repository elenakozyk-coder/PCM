import type { OpenRouterConfig, OpenRouterModelInfo, AIToneOfVoice } from "./types/openrouter";

export const OPENROUTER_CONFIG_KEY = "pcm_openrouter_config_v1";
export const OPENROUTER_CONFIG_EVENT = "pcm:openrouter-config-updated";

export const AI_TONES: Record<AIToneOfVoice, string> = {
  marketplace_standard: "Стандарт маркетплейсів",
  expert_technical: "Експертний / технічний",
  persuasive_sales: "Продаючий",
  concise_minimal: "Лаконічний",
};

export const DEFAULT_OPENROUTER_CONFIG: OpenRouterConfig = {
  apiKey: "",
  selectedModel: "openrouter/auto",
  fallbackModels: [
    "google/gemini-3.8-flash",
    "openai/gpt-4o-mini",
    "deepseek/deepseek-chat",
    "openrouter/free",
  ],
  enableAutoFallback: true,
  toneOfVoice: "marketplace_standard",
  temperature: 0.35,
  maxTokens: 2500,
  includeHtmlFormattingInDescription: false,
  autoGenerateSearchTags: true,
  lastVerifiedAt: null,
  lastVerificationStatus: "unverified",
  lastVerificationMessage: null,
  accountCreditsInfo: null,
};

export const CURATED_OPENROUTER_MODELS: OpenRouterModelInfo[] = [
  { id: "openrouter/auto", name: "OpenRouter · автовибір", contextLength: 2000000, promptPricePerMillion: null, completionPricePerMillion: null, isFree: false, recommendedFor: "OpenRouter обирає модель під завдання" },
  { id: "google/gemini-3.8-flash", name: "Gemini 3.8 Flash", contextLength: 1048576, promptPricePerMillion: 0.825, completionPricePerMillion: 4.125, isFree: false, recommendedFor: "Картки товарів, характеристики й фото" },
  { id: "openai/gpt-4o-mini", name: "GPT-4o mini", contextLength: 128000, promptPricePerMillion: 0.15, completionPricePerMillion: 0.6, isFree: false, recommendedFor: "Структурований вміст і адаптація під маркетплейси" },
  { id: "anthropic/claude-sonnet-5.5", name: "Claude Sonnet 5.5", contextLength: 1000000, promptPricePerMillion: 2, completionPricePerMillion: 10, isFree: false, recommendedFor: "Розгорнуті описи українською" },
  { id: "deepseek/deepseek-chat", name: "DeepSeek Chat", contextLength: 163840, promptPricePerMillion: 0.32, completionPricePerMillion: 0.89, isFree: false, recommendedFor: "Збагачення каталогу та аналіз характеристик" },
  { id: "openrouter/free", name: "OpenRouter · безкоштовний автовибір", contextLength: 200000, promptPricePerMillion: 0, completionPricePerMillion: 0, isFree: true, recommendedFor: "Генерація в межах безкоштовного тарифу OpenRouter" },
];

const legacyKeys = ["openrouter_api_key", "openRouterApiKey", "pcm_openrouter_key", "pcm_ai_api_key"];
const integrationKey = "pcm_integrations_config_v1";
const legacySlots = [...legacyKeys, integrationKey];
const memory = new Map<string, OpenRouterConfig>();
const imported = new Map<string, OpenRouterConfig>();
type StoredConfig = { profiles?: Record<string, OpenRouterConfig>; legacyOwner?: string } & Partial<OpenRouterConfig>;

export function validModelId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z\d][a-z\d._-]*\/[a-z\d][a-z\d._:/-]{0,125}$/i.test(value);
}

export function cleanOpenRouterKey(value: unknown) {
  const text = typeof value === "string" ? value.trim() : "";
  return /^[!-~]{1,2000}$/.test(text) && !/[•*]/.test(text) ? text : "";
}

function read(): StoredConfig {
  try {
    const parsed = JSON.parse(localStorage.getItem(OPENROUTER_CONFIG_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function integrationKeyFrom(raw: string) {
  try {
    const value = JSON.parse(raw);
    const provider = value?.openrouter ?? value?.openRouter ?? value?.providers?.openrouter ??
      value?.integrations?.openrouter ?? value?.ai?.openrouter;
    return cleanOpenRouterKey(typeof provider === "string" ? provider :
      provider?.apiKey ?? provider?.key ?? provider?.token ?? value?.openrouter_api_key ??
      value?.openRouterApiKey ?? value?.openRouterKey) ||
      (value?.provider === "openrouter" ? cleanOpenRouterKey(value.apiKey ?? value.token) : "");
  } catch {
    return "";
  }
}

function legacyBrowserKey() {
  for (const scope of ["localStorage", "sessionStorage"] as const) {
    try {
      for (const slot of legacySlots) {
        const raw = window[scope].getItem(slot) || "";
        const key = slot === integrationKey ? integrationKeyFrom(raw) : cleanOpenRouterKey(raw);
        if (key && (slot !== "pcm_ai_api_key" || key.startsWith("sk-or-"))) return key;
      }
    } catch {
      // A blocked storage area does not prevent use of the other sources.
    }
  }
  return cleanOpenRouterKey(import.meta.env?.VITE_OPENROUTER_API_KEY);
}

function normalize(value?: Partial<OpenRouterConfig>): OpenRouterConfig {
  const defaults = DEFAULT_OPENROUTER_CONFIG;
  return {
    ...defaults, ...value,
    apiKey: cleanOpenRouterKey(value?.apiKey),
    selectedModel: validModelId(value?.selectedModel) ? value.selectedModel : defaults.selectedModel,
    fallbackModels: Array.isArray(value?.fallbackModels) ? [...new Set(value.fallbackModels.filter(validModelId))].slice(0, 4) : [...defaults.fallbackModels],
    toneOfVoice: value?.toneOfVoice && Object.hasOwn(AI_TONES, value.toneOfVoice) ? value.toneOfVoice : defaults.toneOfVoice,
    enableAutoFallback: value?.enableAutoFallback !== false,
    autoGenerateSearchTags: value?.autoGenerateSearchTags !== false,
    includeHtmlFormattingInDescription: value?.includeHtmlFormattingInDescription === true,
    temperature: typeof value?.temperature === "number" && Number.isFinite(value.temperature) ? Math.min(1, Math.max(0, value.temperature)) : defaults.temperature,
    maxTokens: typeof value?.maxTokens === "number" && Number.isFinite(value.maxTokens) ? Math.min(8192, Math.max(20, Math.floor(value.maxTokens))) : defaults.maxTokens,
  };
}

function write(scope: string, config: OpenRouterConfig, stored: StoredConfig, legacyOwner = stored.legacyOwner) {
  try {
    localStorage.setItem(OPENROUTER_CONFIG_KEY, JSON.stringify({ profiles: { ...stored.profiles, [scope]: config }, legacyOwner }));
    memory.delete(scope);
  } catch {
    memory.set(scope, config);
  }
  // Read the credential from storage instead of broadcasting it to listeners.
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(OPENROUTER_CONFIG_EVENT, { detail: { scope } }));
  return config;
}

export const openRouterConfigService = {
  getConfig(scope: string): OpenRouterConfig {
    const stored = read();
    const saved = memory.get(scope) ?? stored.profiles?.[scope];
    if (saved) return normalize(saved);
    if (stored.legacyOwner && stored.legacyOwner !== scope) return normalize();
    const topLevel = stored.profiles ? undefined : stored;
    const apiKey = cleanOpenRouterKey(topLevel?.apiKey) || legacyBrowserKey();
    if (!apiKey) return normalize(topLevel);
    const config = normalize({ ...topLevel, apiKey, lastVerificationStatus: "unverified", lastVerifiedAt: null, lastVerificationMessage: null });
    if (imported.get(scope)?.apiKey === apiKey) return config;
    imported.set(scope, config);
    return write(scope, config, stored, scope);
  },
  saveConfig(scope: string, partial: Partial<OpenRouterConfig>): OpenRouterConfig {
    const current = this.getConfig(scope);
    const config = normalize({ ...current, ...partial });
    if (current.apiKey !== config.apiKey || current.selectedModel !== config.selectedModel) {
      config.lastVerificationStatus = "unverified";
      config.lastVerifiedAt = null;
      config.lastVerificationMessage = null;
      config.accountCreditsInfo = null;
    }
    return write(scope, config, read());
  },
  hasSavedConfig(scope: string) {
    const stored = read();
    return !!(memory.has(scope) || stored.profiles?.[scope]);
  },
};
