export type SimulatedRole = "owner" | "deputy" | "moderator" | "admin";
export type StaffRole = SimulatedRole | "user";
export const simulatedRoles: Record<StaffRole, string> = {
  owner: "Власник",
  deputy: "Заступник",
  moderator: "Модератор",
  admin: "Адміністратор",
  user: "Користувач",
};
const rank: Record<StaffRole, number> = {
  owner: 4,
  deputy: 3,
  moderator: 2,
  admin: 1,
  user: 0,
};

// The playground never changes the authenticated user's server permissions.
export function canSimulate(
  actor: SimulatedRole,
  target: StaffRole,
  action: "ban" | "delete" | "role",
  nextRole?: StaffRole,
) {
  if (target === "owner" || rank[target] >= rank[actor]) return false;
  if (actor === "admin" && action !== "ban") return false;
  if (action === "role" && nextRole !== undefined)
    return nextRole !== "owner" && rank[nextRole] < rank[actor];
  return true;
}
