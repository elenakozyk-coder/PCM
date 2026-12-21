import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  authorizedHeaders,
  json,
  request,
  workspacePath,
} from "./api";
import type { User, Workspace } from "./types";

export type SafetyState = {
  locked: boolean;
  incident_id: string | null;
  locked_at: string | null;
  message: string;
  can_unlock: boolean;
  totp_enabled: boolean;
  password_confirmation_available: boolean;
  recovery_codes_remaining: number;
  recent_login_available?: boolean;
  telegram_chat_id: string;
  email_configured: boolean;
  telegram_configured: boolean;
  notifications: {
    channel: string;
    status: string;
    message: string;
    sent_at: string | null;
  }[];
};
export type RecoveryLink = {
  workspace_id: string;
  incident_id: string;
  token: string;
};
export type Proof = {
  password?: string;
  code?: string;
  recovery_code?: string;
  recent_login_confirmation?: boolean;
};
export const safetyPath = (id: string, suffix: string) =>
  workspacePath(id, "/security/" + suffix);
export function parseSafety(value: unknown): SafetyState {
  const data = value as SafetyState;
  if (
    !data ||
    typeof data.locked !== "boolean" ||
    typeof data.can_unlock !== "boolean" ||
    typeof data.totp_enabled !== "boolean" ||
    !Array.isArray(data.notifications) ||
    (data.locked && (typeof data.incident_id !== "string" || !data.incident_id))
  )
    throw new Error("Не вдалося прочитати стан захисту");
  return data;
}
export function readRecoveryLink(): RecoveryLink | null {
  const match = location.hash.match(
    /^#security-recovery\/([a-f0-9]{32})\/([a-f0-9]{32})\/([A-Za-z0-9_-]{43})$/,
  );
  if (!match) return null;
  history.replaceState(
    null,
    "",
    location.pathname + location.search + "#products",
  );
  return { workspace_id: match[1], incident_id: match[2], token: match[3] };
}
async function backgroundStatus(id: string, signal?: AbortSignal) {
  // A failed background check never clears a known lock or signs the user out.
  // Interactive API requests still enforce normal 401 handling and server gates.
  const response = await fetch("/api/v1" + safetyPath(id, "status"), {
    headers: authorizedHeaders(),
    credentials: "include",
    signal,
  });
  if (!response.ok)
    throw new ApiError(response.status, "Стан захисту тимчасово недоступний");
  return parseSafety(await response.json());
}
export async function getSafety(id: string, signal?: AbortSignal) {
  return parseSafety(await request(safetyPath(id, "status"), { signal }));
}
export async function unlockWorkspace(
  id: string,
  incident: string,
  proof: Proof,
  token?: string,
) {
  return parseSafety(
    await request(
      safetyPath(id, "unlock"),
      json("POST", {
        ...proof,
        incident_id: incident,
        notification_token: token || "",
      }),
    ),
  );
}
export async function resendSecurity(id: string) {
  return parseSafety(await request(safetyPath(id, "notify"), json("POST")));
}
function sessionSafetyState(
  workspace?: Workspace,
  user?: User,
): SafetyState | null {
  if (!workspace?.security_locked_at) return null;
  return {
    locked: true,
    incident_id: workspace.security_incident_id || null,
    locked_at: workspace.security_locked_at,
    message: "Suspicious activity detected. Awaiting Boss's confirmation.",
    can_unlock: isWorkspaceOwner(workspace) && !user?.is_guest,
    totp_enabled: false,
    password_confirmation_available: false,
    recovery_codes_remaining: 0,
    telegram_chat_id: "",
    email_configured: false,
    telegram_configured: false,
    notifications: [],
  };
}
export function useWorkspaceSafety(workspace?: Workspace, user?: User) {
  const [snapshot, setSnapshot] = useState<{
    workspaceId: string | null;
    state: SafetyState | null;
  }>(() => ({
    workspaceId: workspace?.id ?? null,
    state: sessionSafetyState(workspace, user),
  }));
  const [checkedWorkspaceId, setCheckedWorkspaceId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const state =
    snapshot.workspaceId === workspace?.id
      ? snapshot.state
      : sessionSafetyState(workspace, user);
  const ready = !!workspace && checkedWorkspaceId === workspace.id;
  const setState = useCallback(
    (next: SafetyState | null) => {
      setSnapshot({ workspaceId: workspace?.id ?? null, state: next });
    },
    [workspace?.id],
  );
  const refresh = useCallback(async () => {
    if (!workspace) return;
    try {
      const result = await backgroundStatus(workspace.id);
      setSnapshot({ workspaceId: workspace.id, state: result });
      setCheckedWorkspaceId(workspace.id);
      setError("");
      return result;
    } catch (cause) {
      setError((cause as Error).message || "Не вдалося перевірити захист простору");
      throw cause;
    }
  }, [workspace?.id]);
  useEffect(() => {
    if (!workspace || !user) {
      setSnapshot({ workspaceId: null, state: null });
      setCheckedWorkspaceId(null);
      setError("");
      return;
    }
    const controller = new AbortController();
    setSnapshot({
      workspaceId: workspace.id,
      state: sessionSafetyState(workspace, user),
    });
    setCheckedWorkspaceId(null);
    setError("");
    let statusVerified = false;
    let checking = false;
    const check = async () => {
      if (checking || controller.signal.aborted || document.hidden) return;
      checking = true;
      try {
        const next = await backgroundStatus(workspace.id, controller.signal);
        if (!controller.signal.aborted) {
          setSnapshot({ workspaceId: workspace.id, state: next });
          setCheckedWorkspaceId(workspace.id);
          setError("");
          statusVerified = true;
        }
      } catch (cause) {
        if (!controller.signal.aborted && !statusVerified)
          setError((cause as Error).message || "Не вдалося перевірити захист простору");
      } finally {
        checking = false;
      }
    };
    const locked = (event: Event) => {
      const data = (
        event as CustomEvent<{ workspace_id?: string; incident_id?: string }>
      ).detail;
      if (data?.workspace_id !== workspace.id) return;
      setSnapshot((previous) => {
        const previousState =
          previous.workspaceId === workspace.id
            ? previous.state
            : sessionSafetyState(workspace, user);
        return {
          workspaceId: workspace.id,
          state: {
            ...(previousState || {
              can_unlock: isWorkspaceOwner(workspace) && !user.is_guest,
              totp_enabled: false,
              password_confirmation_available: false,
              recovery_codes_remaining: 0,
              telegram_chat_id: "",
              email_configured: false,
              telegram_configured: false,
              notifications: [],
            }),
            locked: true,
            locked_at: new Date().toISOString(),
            incident_id: data.incident_id || null,
            message: "Suspicious activity detected. Awaiting Boss's confirmation.",
          },
        };
      });
      void check();
    };
    void check();
    const timer = window.setInterval(check, 3000);
    window.addEventListener("workspace-security-locked", locked);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("workspace-security-locked", locked);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [workspace?.id, user?.id]);
  return { state, setState, refresh, ready, error };
}
import { isWorkspaceOwner } from "./permissions";
