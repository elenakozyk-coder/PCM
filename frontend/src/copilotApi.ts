import { json, request, workspacePath } from "./api";
import type { Route } from "./types";

type CopilotRoute = Exclude<Route, "dashboard" | "not-found" | "worker">;

export const routeLabels: Record<CopilotRoute, string> = {
  admin: "Кабінет керування",
  integrations: "Інтеграції",
  achievements: "Досягнення",
  products: "Каталог товарів",
  inventory: "Склади та залишки",
  billing: "Тариф і підписка",
  settings: "Налаштування",
  logs: "Журнал операцій",
  library: "Бібліотека знань",
};
export type CopilotCapabilities = {
  mode: "local" | "claude";
  reason: "missing_key" | "retired_model" | "access_disabled" | null;
  message: string;
  can_create_workspace: boolean;
  routes: CopilotRoute[];
};
export type CopilotResult = { source: "local" | "claude" } & (
  | { action: "navigate"; route: CopilotRoute }
  | { action: "open_workspace" }
  | { action: "reply"; message: string }
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isRoute = (value: unknown): value is CopilotRoute =>
  typeof value === "string" && Object.hasOwn(routeLabels, value);

export function parseCopilotResult(value: unknown): CopilotResult {
  if (
    isRecord(value) &&
    (value.source === "local" || value.source === "claude")
  ) {
    const keys = Object.keys(value).sort().join(",");
    if (
      (value.action === "navigate" &&
        keys === "action,route,source" &&
        isRoute(value.route)) ||
      (value.action === "open_workspace" && keys === "action,source") ||
      (value.action === "reply" &&
        keys === "action,message,source" &&
        typeof value.message === "string" &&
        value.message.trim().length > 0 &&
        value.message.length <= 4000)
    )
      return value as CopilotResult;
  }
  throw new Error(
    "Помічник повернув непідтримувану дію. Жодних переходів не виконано",
  );
}

export async function getCopilotCapabilities(
  workspaceId: string,
  signal: AbortSignal,
) {
  const value = await request<unknown>(
    workspacePath(workspaceId, "/copilot/capabilities"),
    { signal },
  );
  if (
    !isRecord(value) ||
    (value.mode !== "local" && value.mode !== "claude") ||
    ![null, "missing_key", "retired_model", "access_disabled"].some(
      (reason) => reason === value.reason,
    ) ||
    typeof value.message !== "string" ||
    typeof value.can_create_workspace !== "boolean" ||
    !Array.isArray(value.routes) ||
    !value.routes.every(isRoute) ||
    (value.mode === "claude") !== (value.reason === null)
  ) {
    throw new Error(
      "Не вдалося прочитати налаштування помічника. Повторіть перевірку",
    );
  }
  return value as CopilotCapabilities;
}

export async function sendCopilotCommand(
  workspaceId: string,
  message: string,
  currentRoute: Route,
  signal: AbortSignal,
  localOnly = false,
) {
  const result = await request<unknown>(
    workspacePath(workspaceId, "/copilot"),
    {
      ...json("POST", { message: message.trim(), current_route: currentRoute, ...(localOnly ? { local_only: true } : {}) }),
      signal,
    },
  );
  return localOnly && result === null ? null : parseCopilotResult(result);
}
