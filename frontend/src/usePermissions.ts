import type { Workspace } from "./types";
import { can } from "./permissions";

export type Role =
  | "owner"
  | "admin"
  | "manager"
  | "content_editor"
  | "packer"
  | "viewer";

export interface PermissionMatrix {
  canViewCatalog: boolean;
  canCreateProduct: boolean;
  canEditContent: boolean;
  canEditPricingAndCost: boolean;
  canEditStockOnly: boolean;
  canDeleteProduct: boolean;
  canSyncMarketplaces: boolean;
  canManageTeam: boolean;
  canDeleteWorkspace: boolean;
}

const MATRIX: Record<Role, PermissionMatrix> = {
  owner: {
    canViewCatalog: true,
    canCreateProduct: true,
    canEditContent: true,
    canEditPricingAndCost: true,
    canEditStockOnly: true,
    canDeleteProduct: true,
    canSyncMarketplaces: true,
    canManageTeam: true,
    canDeleteWorkspace: true,
  },
  admin: {
    canViewCatalog: true,
    canCreateProduct: true,
    canEditContent: true,
    canEditPricingAndCost: true,
    canEditStockOnly: true,
    canDeleteProduct: true,
    canSyncMarketplaces: true,
    canManageTeam: true,
    canDeleteWorkspace: false,
  },
  manager: {
    canViewCatalog: true,
    canCreateProduct: true,
    canEditContent: true,
    canEditPricingAndCost: true,
    canEditStockOnly: true,
    canDeleteProduct: false,
    canSyncMarketplaces: true,
    canManageTeam: false,
    canDeleteWorkspace: false,
  },
  content_editor: {
    canViewCatalog: true,
    canCreateProduct: false,
    canEditContent: true,
    canEditPricingAndCost: false,
    canEditStockOnly: false,
    canDeleteProduct: false,
    canSyncMarketplaces: false,
    canManageTeam: false,
    canDeleteWorkspace: false,
  },
  packer: {
    canViewCatalog: true,
    canCreateProduct: false,
    canEditContent: false,
    canEditPricingAndCost: false,
    canEditStockOnly: true,
    canDeleteProduct: false,
    canSyncMarketplaces: false,
    canManageTeam: false,
    canDeleteWorkspace: false,
  },
  viewer: {
    canViewCatalog: true,
    canCreateProduct: false,
    canEditContent: false,
    canEditPricingAndCost: false,
    canEditStockOnly: false,
    canDeleteProduct: false,
    canSyncMarketplaces: false,
    canManageTeam: false,
    canDeleteWorkspace: false,
  },
};

export function roleFromWorkspace(workspace: Workspace): Role {
  if (workspace.role === "boss") return "owner";
  if (workspace.role === "worker") return "content_editor";
  const role = (workspace.role ?? "viewer") as Role;
  return role in MATRIX ? role : "viewer";
}

export function usePermissions(workspace: Workspace): PermissionMatrix {
  const role = MATRIX[roleFromWorkspace(workspace)];
  return {
    ...role,
    canCreateProduct: (role.canCreateProduct && can(workspace, "products:create")) ||
      (workspace.role === "worker" && can(workspace, "products:write")),
    canEditContent: role.canEditContent && can(workspace, "products:write"),
    canEditPricingAndCost: role.canEditPricingAndCost && (can(workspace, "products:pricing") || can(workspace, "products:write")),
    canEditStockOnly: role.canEditStockOnly && (can(workspace, "products:stock") || role.canEditPricingAndCost && can(workspace, "products:write")),
    canDeleteProduct: role.canDeleteProduct && can(workspace, "products:trash"),
    canSyncMarketplaces: role.canSyncMarketplaces && (can(workspace, "integrations:sync") || can(workspace, "products:export")),
    canManageTeam: role.canManageTeam && can(workspace, "team:manage"),
    canDeleteWorkspace: role.canDeleteWorkspace && can(workspace, "workspaces:delete"),
  };
}

export const restrictedAction = "Недостатньо прав для вашої ролі";

export const ROLE_LABEL: Record<Role, string> = {
  owner: "Власник",
  admin: "Адміністратор",
  manager: "Менеджер",
  content_editor: "Редактор контенту",
  packer: "Пакувальник",
  viewer: "Спостерігач",
};

export const ROLE_ORDER: Role[] = [
  "owner",
  "admin",
  "manager",
  "content_editor",
  "packer",
  "viewer",
];
