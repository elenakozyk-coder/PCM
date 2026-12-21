export type User = {
  id: string;
  email: string | null;
  name: string;
  full_name?: string;
  account_type?: "FOP" | "Company";
  workspace_id?: string | null;
  is_active?: boolean;
  is_guest: boolean;
  is_founder?: boolean;
  is_beta_assistant?: boolean;
  provider?: "google" | "apple" | null;
  has_local_credentials?: boolean;
  onboarded: boolean;
  email_verified: boolean;
  expires_at: string | null;
  preferences?: { leaderboard_opt_in: boolean; mascot_enabled: boolean };
};
export type Workspace = {
  id: string;
  name: string;
  account_type: "FOP" | "Company";
  plan: string;
  mcp_enabled: boolean;
  product_count: number;
  role?: "owner" | "admin" | "manager" | "content_editor" | "packer" | "viewer" | "boss" | "worker";
  permissions?: string[];
  security_locked_at?: string | null;
  security_incident_id?: string | null;
  addons?: Record<string, boolean>;
};
export type Session = {
  user: User;
  workspaces: Workspace[];
  access_token?: string;
  token_type?: "bearer";
};
export type Route =
  | "dashboard"
  | "products"
  | "inventory"
  | "library"
  | "billing"
  | "logs"
  | "settings"
  | "achievements"
  | "admin"
  | "integrations"
  | "worker"
  | "not-found";
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type Card = {
  id: string;
  workspace_id: string;
  sku: string;
  barcode: string;
  title: string;
  description: string;
  short_summary?: string;
  category: string;
  price: string | null;
  cost_price?: string | null;
  stock?: number | null;
  currency: string;
  attributes: Record<string, JsonValue>;
  translations?: Record<string, { title: string; description: string }>;
  seo_tags?: string[];
  marketplaces?: Record<string, boolean>;
  marketplace_overrides?: Partial<Record<MarketplaceId, ListingOverride>>;
  image_urls: string[];
  image_metadata?: Record<string, ImageMetadata>;
  image_url?: string | null;
  height_cm: string | null;
  width_cm: string | null;
  length_cm: string | null;
  weight_kg: string | null;
  notes: string;
  status: string;
  version: number;
  origin?: string;
  marketplace_readiness?: Record<string, MarketplaceReadiness>;
  images_count?: number;
  last_synced_at?: string | null;
  created_at?: string;
  updated_at?: string;
};
export type CardInput = Omit<
  Card,
  "id" | "workspace_id" | "status" | "version" | "image_url" | "origin" | "marketplace_readiness" | "images_count" | "last_synced_at" | "created_at" | "updated_at"
>;
export type ProductCard = Pick<Card, "id" | "sku" | "description" | "status" | "image_url" | "marketplace_readiness"> & {
  name: string;
  price: number | null;
  stock_quantity: number | null;
};
export type Plan = {
  price: number;
  sku_limit: number;
  suppliers: number;
  managers: number;
  workers?: number;
  ai_tickets_monthly?: number | null;
  support: string;
  popular: boolean;
  currency: "EUR";
  billing_interval: "month";
  marketplaces: number;
  updates_per_hour: number;
  rozetka_parser: boolean;
  basic_upload: boolean;
  standard_import: string;
  mcp_price: number | null;
};
export type PlanName = "START" | "GROWTH" | "SCALE";
export type AddonId = "TTN";
export type Addon = {
  id: AddonId;
  label: string;
  price: number;
  description: string;
  features: string[];
  enabled: boolean;
};
export type Subscription = {
  plan: PlanName;
  mcp_enabled: boolean;
  addons: Record<AddonId, boolean>;
  used: number;
  sku_limit: number;
  sku_remaining: number;
  utilization_percent: number;
  managers_used: number;
  managers_limit: number;
  workers_used?: number;
  workers_limit?: number;
  managers_pending?: number;
  workers_pending?: number;
  extra_manager_seats?: number;
  extra_worker_seats?: number;
  monthly_price: number;
  currency: "EUR";
  billing_interval: "month";
  billing_mode: "beta" | "monobank";
  payment_connected: boolean;
  paid_access?: boolean;
  can_manage: boolean;
  readonly_reason: string | null;
};
export type SubscriptionEvent = {
  id: string;
  created_at: string;
  actor_id: string;
  previous_plan: PlanName;
  plan: PlanName;
  previous_mcp_enabled: boolean;
  mcp_enabled: boolean;
  addons?: Record<AddonId, boolean>;
  message: string;
};
export type BatchState = {
  id: string;
  status: string;
  total: number;
  done: number;
  errors: number;
  items: { id: string; filename: string; status: string; message: string }[];
};
export type Log = {
  id: string;
  status: string;
  tone: "success" | "attention" | "pending";
  severity?: "info" | "warning" | "critical" | "security";
  destination: string;
  message: string;
  created_at: string;
  snapshot: Partial<Card>;
};

// Worker Portal types
export type WorkerRole = "packer" | "viewer";
export type WorkerPermissions = {
  orders_read?: boolean;
  orders_pack?: boolean;
  ttn_print?: boolean;
  labels_print?: boolean;
  products_read_basic?: boolean;
  warehouse_stock?: boolean;
  reports_read?: boolean;
};
export type WorkerSession = {
  user: Pick<User, "id" | "email" | "name">;
  workspace: Pick<Workspace, "id" | "name">;
  role: WorkerRole;
  permissions: WorkerPermissions;
};

export type CategorySchema = {
  id: string;
  workspace_id: string;
  category: string;
  version: number;
  schema_json: JsonValue;
  marketplace_map: JsonValue;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type ValidationError = {
  field: string;
  message: string;
  marketplace?: string;
  severity: "error" | "warning";
};

export type MarketplaceReadiness = {
  status: "ready" | "missing_fields" | "invalid" | "not_enabled";
  missing_fields: string[];
  invalid_fields: string[];
};

export type ValidationResult = {
  valid: boolean;
  errors: ValidationError[];
  warnings: ValidationError[];
  marketplace_readiness: Record<string, MarketplaceReadiness>;
};

export const emptyCard = (): CardInput => ({
  sku: "",
  barcode: "",
  title: "",
  description: "",
  category: "",
  price: null,
  cost_price: null,
  stock: 0,
  currency: "UAH",
  attributes: {},
  translations: {},
  seo_tags: [],
  short_summary: "",
  marketplaces: {},
  marketplace_overrides: {},
  image_urls: [],
  image_metadata: {},
  height_cm: null,
  width_cm: null,
  length_cm: null,
  weight_kg: null,
  notes: "",
});
export function cardInput(card: Card): CardInput {
  const { id, workspace_id, status, version, image_url, origin, marketplace_readiness, images_count, last_synced_at, created_at, updated_at, ...input } =
    card;
  return input;
}

export type ProductStatus = "active" | "draft" | "archived";
export type MarketplaceId = "rozetka" | "prom" | "monomarket";
export const MARKETPLACE_IDS = ["rozetka", "prom", "monomarket"] as const satisfies readonly MarketplaceId[];

export interface ProductAttribute {
  id: string;
  name: string;
  value: string;
  unit?: string;
  required?: boolean;
}

export interface ImageMetadata {
  altText?: string;
  tags?: string[];
}

export interface ProductImageItem extends ImageMetadata {
  id: string;
  url: string;
  indexedDbKey?: string;
  fileName: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  isMain: boolean;
  order: number;
}

export interface ListingOverride {
  customTitle?: string | null;
  customDescription?: string | null;
  searchKeywords?: string[];
  bulletHighlights?: string[];
  suggestedCategoryPath?: string | null;
  customPrice?: number | null;
  categoryCode?: string | null;
}

export type MarketplaceSyncStatus = "synced" | "ready" | "validation_error" | "not_configured";

export interface MarketplaceOverride extends ListingOverride {
  enabled: boolean;
  syncStatus: MarketplaceSyncStatus;
  lastSyncedAt?: string;
  validationErrors?: string[];
}

export interface Product {
  id: string;
  sku: string;
  title: string;
  description: string;
  shortSummary?: string;
  seoKeywords?: string[];
  category: string;
  brand?: string;
  price: number;
  currency?: string;
  costPrice: number | null;
  stock: number;
  status: ProductStatus;
  images: ProductImageItem[];
  attributes: ProductAttribute[];
  marketplaces: Record<MarketplaceId, MarketplaceOverride>;
  createdAt: string;
  updatedAt: string;
}

export interface ValidationIssue {
  code: string;
  marketplace: MarketplaceId | "general";
  message: string;
  targetTab: "basic" | "attributes" | "marketplaces" | "images";
  fieldSelector: string;
}
