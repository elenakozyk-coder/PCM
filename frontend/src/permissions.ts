import type { Workspace } from "./types";

// Capabilities come from /auth/me. Old sessions are refreshed by AuthProvider;
// API authorization remains authoritative if a role changes in another tab.
export function can(workspace: Workspace, permission: string) {
  if (workspace.permissions) {
    return workspace.permissions.some((allowed) =>
      allowed === permission || (allowed.endsWith("*") && permission.startsWith(allowed.slice(0, -1))),
    );
  }
  if (workspace.role === "worker") return permission === "products:write";
  if (workspace.role === "manager")
    return !["settings:manage", "team:manage"].includes(permission);
  return true; // Compatibility for the preceding session DTO during a rolling upgrade.
}

export function isWorkspaceOwner(workspace: Workspace) {
  return workspace.role === "owner" || workspace.role === "boss";
}

export const roleLabel = {
  boss: "Boss · Власник",
  owner: "Власник",
  admin: "Адміністратор",
  manager: "Manager · Менеджер",
  worker: "Worker · Працівник",
  content_editor: "Редактор контенту",
  packer: "Пакувальник",
  viewer: "Спостерігач",
};
