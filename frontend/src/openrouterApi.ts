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
