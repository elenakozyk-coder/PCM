import type { Session } from "./types";

export function parseAuthSession(
  value: unknown,
  requireToken = false,
): Session {
  const data = value as Partial<Session> | null;
  if (
    !data ||
    typeof data !== "object" ||
    !data.user ||
    typeof data.user.id !== "string" ||
    typeof data.user.name !== "string" ||
    typeof data.user.is_guest !== "boolean" ||
    typeof data.user.onboarded !== "boolean" ||
    !Array.isArray(data.workspaces) ||
    data.workspaces.some(
      (item) =>
        !item || typeof item.id !== "string" || typeof item.name !== "string",
    ) ||
    (data.access_token !== undefined &&
      (typeof data.access_token !== "string" || !data.access_token)) ||
    (requireToken && !data.access_token)
  ) {
    throw new Error(
      "Сервер повернув некоректні дані авторизації. Спробуйте увійти ще раз",
    );
  }
  if (!data.workspaces.length)
    throw new Error(
      "В акаунті немає доступного робочого простору. Зверніться до адміністратора",
    );
  return data as Session;
}
