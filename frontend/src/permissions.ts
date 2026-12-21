import type { Workspace } from "./types";

// Capabilities come from /auth/me. Old sessions are refreshed by AuthProvider;
// API authorization remains authoritative if a role changes in another tab.
export function can(workspace: Workspace, permission: string) {
  if (workspace.permissions) {
    return workspace.permissions.some((allowed) =>
      allowed === permission || (allowed.endsWith("*") && permission.startsWith(allowed.slice(0, -1))),
    );
  }
  if (workspace.role === "owner" || workspace.role === "boss") return true;
  if (workspace.role === "admin") return permission !== "workspaces:delete" && !permission.startsWith("billing:");
  if (workspace.role === "manager") return (
    (permission.startsWith("products:") && permission !== "products:trash") ||
    ["integrations:sync", "inventory:read", "inventory:write", "audit:read", "orders:read", "orders:write"].includes(permission)
  );
  if (workspace.role === "content_editor")
    return ["products:read", "products:write", "products:images", "products:seo", "products:translations"].includes(permission);
  if (workspace.role === "packer")
    return ["products:read_basic", "products:stock", "inventory:read", "orders:read", "orders:pack"].includes(permission);
  if (workspace.role === "worker") return ["products:write", "products:create", "inventory:read"].includes(permission);
  return ["products:read", "orders:read", "reports:read"].includes(permission);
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
