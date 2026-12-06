import { json, request, workspacePath } from "./api";

export type OpenRouterStatus = {
  configured: boolean;
  verified: boolean;
  source: "workspace" | "server" | "none";
  model: string;
  default_model: string;
  free_only: boolean;
  can_manage: boolean;
};

export type OpenRouterTestResult = {
  verified: boolean;
  inference_verified: boolean;
  message: string;
};

export const OPENROUTER_PRESET_MODELS = [
  { id: "openrouter/free", label: "openrouter/free (Автовибір безкоштовної)" },
  { id: "google/gemini-2.0-flash-exp:free", label: "Gemini 2.0 Flash (Free)" },
  { id: "qwen/qwen2.5-vl-72b-instruct:free", label: "Qwen 2.5 VL 72B (Free)" },
  { id: "google/gemini-2.5-flash", label: "Gemini 2.5 Flash (Vision)" },
  { id: "openai/gpt-4o-mini", label: "GPT-4o mini (Vision)" },
  { id: "anthropic/claude-3.5-sonnet", label: "Claude 3.5 Sonnet (Vision)" },
] as const;

export const openrouterPath = (workspaceId: string, suffix = "") =>
  workspacePath(workspaceId, "/integrations/openrouter" + suffix);

export const getOpenRouterStatus = (
  workspaceId: string,
  signal?: AbortSignal,
) => request<OpenRouterStatus>(openrouterPath(workspaceId), { signal });

export function saveOpenRouterConfig(
  workspaceId: string,
  payload: { token?: string; model?: string },
) {
  const body: { token?: string; model?: string } = {};
  if (payload.token && payload.token.trim()) {
    body.token = payload.token.trim();
  }
  if (payload.model && payload.model.trim()) {
    body.model = payload.model.trim();
  }
  return request<OpenRouterStatus>(
    openrouterPath(workspaceId),
    json("PUT", body),
  );
}

export const testOpenRouterKey = (workspaceId: string) =>
  request<OpenRouterTestResult>(
    openrouterPath(workspaceId, "/test"),
    json("POST"),
  );

export const deleteOpenRouterKey = (workspaceId: string) =>
  request<OpenRouterStatus>(openrouterPath(workspaceId), { method: "DELETE" });
