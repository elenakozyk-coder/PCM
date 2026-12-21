export type OpenRouterModelId = string;

export type AIToneOfVoice =
  | "marketplace_standard"
  | "expert_technical"
  | "persuasive_sales"
  | "concise_minimal";

export type AIActionType =
  | "test_connection"
  | "full_product_autofill"
  | "generate_titles"
  | "generate_description"
  | "categorize_product"
  | "autofill_attributes"
  | "optimize_marketplaces"
  | "fix_validation_issues"
  | "translate_to_ukrainian"
  | "describe_images"
  | "batch_enrich_product"
  | "generate_from_photo"
  | "catalog_assistant";

export interface OpenRouterCredits {
  label?: string;
  usage?: number;
  limit?: number | null;
  isFreeTier?: boolean;
}

export interface OpenRouterConfig {
  apiKey: string;
  selectedModel: OpenRouterModelId;
  fallbackModels: OpenRouterModelId[];
  enableAutoFallback: boolean;
  toneOfVoice: AIToneOfVoice;
  temperature: number;
  maxTokens: number;
  includeHtmlFormattingInDescription: boolean;
  autoGenerateSearchTags: boolean;
  lastVerifiedAt: string | null;
  lastVerificationStatus: "unverified" | "verified" | "failed";
  lastVerificationMessage: string | null;
  accountCreditsInfo?: OpenRouterCredits | null;
}

export interface OpenRouterModelInfo {
  id: OpenRouterModelId;
  name: string;
  contextLength: number;
  promptPricePerMillion: number | null;
  completionPricePerMillion: number | null;
  isFree: boolean;
  recommendedFor: string;
}

export interface AIAttributeSuggestion {
  name: string;
  value: string;
  unit?: string;
  confidence: "high" | "medium";
}

export interface AIMarketplaceChannelContent {
  title: string;
  description?: string;
  searchKeywords: string[];
  bulletHighlights: string[];
  suggestedCategoryPath: string;
}

export interface AIImageSuggestion {
  order: number;
  altText: string;
  tags: string[];
}

export interface CompletionMetadata {
  modelUsed: string;
  latencyMs: number;
  tokensUsed?: { prompt: number; completion: number; total: number };
}

export interface AIProductAutofillResult extends CompletionMetadata {
  normalizedTitle: string;
  alternativeTitles: { rozetka: string; prom: string; monomarket: string };
  description: string;
  shortSummary: string;
  category: string;
  brand: string;
  attributes: AIAttributeSuggestion[];
  marketplaces: {
    rozetka: AIMarketplaceChannelContent;
    prom: AIMarketplaceChannelContent;
    monomarket: AIMarketplaceChannelContent;
  };
  seoKeywords: string[];
  images: AIImageSuggestion[];
  suggestedRetailPriceUAH?: number | null;
  pricingRationale?: string;
}

export type AIProductSuggestion = Omit<AIProductAutofillResult, keyof CompletionMetadata>;

export interface AITelemetryLogEntry {
  id: string;
  timestamp: string;
  action: AIActionType;
  productSku?: string;
  productTitle?: string;
  requestedModel: string;
  actualModelUsed: string;
  status: "success" | "fallback_success" | "error";
  httpStatus?: number;
  latencyMs: number;
  tokensTotal?: number;
  errorMessage?: string;
  summary: string;
  transport: "proxy" | "direct";
}

export interface AIPrompt {
  systemPrompt: string;
  userPrompt: string;
}

export interface OpenRouterConnection {
  scope: string;
  workspaceId: string;
  config: OpenRouterConfig;
  proxyEnabled: boolean;
  serverConfigured: boolean;
  freeOnly: boolean;
}
