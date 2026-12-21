import { httpSeverity, type Severity } from "./errorLevels";
import type { WorkerSession } from "./types";
export class ApiError extends Error {
  public severity: Severity;
  constructor(
    public status: number,
    message: string,
    public metadata: {
      severity?: Severity;
      error_id?: string;
      workspace_id?: string;
      incident_id?: string;
      renew_at?: string;
      locked_until?: string;
    } = {},
  ) {
    super(message);
    this.severity = metadata.severity || httpSeverity(status);
  }
}

function problem(
  status: number,
  data: Record<string, unknown>,
  fallback: string,
): ApiError {
  const severity = ["info", "warning", "critical", "security"].includes(
    String(data.severity),
  )
    ? (data.severity as Severity)
    : httpSeverity(status);
  const error = new ApiError(
    status,
    typeof data.message === "string" ? data.message : fallback,
    {
      severity,
      ...Object.fromEntries(
        ["error_id", "workspace_id", "incident_id", "renew_at", "locked_until"]
          .filter((key) => typeof data[key] === "string")
          .map((key) => [key, data[key]]),
      ),
    },
  );
  if (status === 423 && typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent("workspace-security-locked", { detail: error.metadata }),
    );
  return error;
}

// The persistent JWT is an HttpOnly cookie. Only this tab's short-lived copy is
// readable by JS; tokens and passwords are never persisted in browser storage.
let accessToken: string | null = null;
export function setAccessToken(token: string | null) {
  accessToken = token;
}
export function authorizedHeaders(input?: HeadersInit): Headers {
  const headers = new Headers(input);
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  return headers;
}

export async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  return apiRequest<T>("/api/v1", path, options);
}

export async function authRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  return apiRequest<T>("/api/auth", path, options);
}

async function apiRequest<T>(
  base: string,
  path: string,
  options: RequestInit,
): Promise<T> {
  const headers = authorizedHeaders(options.headers);
  if (options.body && !(options.body instanceof FormData))
    headers.set("Content-Type", "application/json");
  let response: Response;
  try {
    response = await fetch(base + path, {
      ...options,
      headers,
      credentials: "include",
    });
  } catch {
    throw new ApiError(
      0,
      "Немає зв’язку із сервером. Перевірте підключення та порт 8000.",
    );
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const publicAuth =
      base === "/api/auth" && ["/login", "/register", "/me"].includes(path);
    if (
      response.status === 401 &&
      !publicAuth &&
      path !== "/auth/me" &&
      !["/auth/login", "/auth/register"].includes(path) &&
      !path.startsWith("/auth/email/")
    ) {
      setAccessToken(null);
      window.dispatchEvent(new Event("session-expired"));
    }
    throw problem(
      response.status,
      data,
      data.detail?.message || "Не вдалося виконати запит",
    );
  }
  return response.json();
}

export const json = (method: string, value?: unknown): RequestInit => ({
  method,
  body: value === undefined ? undefined : JSON.stringify(value),
});
export const workspacePath = (id: string, suffix = "") =>
  `/workspaces/${encodeURIComponent(id)}${suffix}`;

export async function download(path: string, filename: string, body?: unknown) {
  let response: Response;
  try {
    response = await fetch("/api/v1" + path, {
      method: body === undefined ? "GET" : "POST",
      credentials: "include",
      headers: authorizedHeaders(
        body === undefined ? undefined : { "Content-Type": "application/json" },
      ),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(
      0,
      "Немає зв’язку із сервером. Спробуйте завантажити файл ще раз.",
    );
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      setAccessToken(null);
      window.dispatchEvent(new Event("session-expired"));
    }
    throw problem(response.status, data, "Не вдалося завантажити файл");
  }
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ===== Billing Addons =====
export async function getAddons(workspaceId: string) {
  return request<{ addons: any[] }>(workspacePath(workspaceId, "/billing/addons"));
}

export async function toggleAddon(workspaceId: string, addonId: string, enabled: boolean) {
  return request<{ message: string }>(workspacePath(workspaceId, `/billing/addons/${addonId}/toggle`), {
    method: "POST",
    body: JSON.stringify({ enabled }),
  });
}

export async function workerRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData))
    headers.set("Content-Type", "application/json");
  let response: Response;
  try {
    response = await fetch("/api/v1/worker" + path, {
      ...options,
      headers,
      credentials: "include",
    });
  } catch {
    throw new ApiError(0, "Немає зв’язку із сервером. Перевірте підключення.");
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && path !== "/me" && path !== "/login") {
      window.dispatchEvent(new Event("worker-session-expired"));
    }
    throw problem(response.status, data, data.detail?.message || "Не вдалося виконати запит");
  }
  return response.json();
}

export const workerApi = {
  login: (email: string, password: string, workspaceId: string) =>
    workerRequest("/login", { method: "POST", body: JSON.stringify({ email, password, workspace_id: workspaceId }) }),
  logout: () => workerRequest("/logout", { method: "POST" }),
  me: () => workerRequest<WorkerSession>("/me"),
  orders: (params: { status?: string; warehouse_id?: string; limit?: number; offset?: number }) => {
    const search = new URLSearchParams(params as Record<string, string>).toString();
    return workerRequest<{ items: unknown[]; total: number }>(`/orders?${search}`);
  },
  orderDetail: (id: string) => workerRequest<{
    id: string;
    customer_name?: string;
    items: { sku: string; name: string; quantity: number; packed_quantity?: number }[];
  }>(`/orders/${encodeURIComponent(id)}`),
  packOrder: (id: string, input: { items: { sku: string; qty: number }[]; box_id?: string; carrier?: string; tracking?: string }) =>
    workerRequest(`/orders/${encodeURIComponent(id)}/pack`, json("POST", input)),
  generateTTN: (id: string, carrier: string, warehouseId?: string) =>
    workerRequest(`/orders/${id}/ttn`, { method: "POST", body: JSON.stringify({ carrier, warehouse_id: warehouseId }) }),
  printLabels: (id: string, format: "thermal_4x6" | "a4_pdf") =>
    workerRequest<{ pdf_url: string }>(`/orders/${encodeURIComponent(id)}/labels`, json("POST", { format })),
  products: (q: string, limit = 20, offset = 0) => workerRequest<{ items: unknown[]; total?: number }>(`/products?q=${encodeURIComponent(q)}&limit=${limit}&offset=${offset}`),
  productDetail: (id: string) => workerRequest(`/products/${id}`),
  scan: (barcode: string) => workerRequest<{ found: boolean; type: string; data: unknown }>("/warehouse/scan", json("POST", { barcode })),
  stock: () => workerRequest("/warehouse/stock"),
  adjustStock: (productId: string, delta: number, reason: string) =>
    workerRequest("/stock/adjust", json("POST", { product_id: productId, delta, reason })),
  actions: (params: { user_id?: string; action?: string; limit?: number; offset?: number }) => {
    const search = new URLSearchParams(params as Record<string, string>).toString();
    return workerRequest<{ items: unknown[]; total?: number }>(`/actions?${search}`);
  },
};
