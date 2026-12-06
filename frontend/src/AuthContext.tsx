import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import toast from "react-hot-toast";
import { ApiError, authRequest, json, request, setAccessToken } from "./api";
import type { Session } from "./types";
import { parseAuthSession } from "./authSession";

export type Registration = {
  email: string;
  password: string;
  confirm_password: string;
  full_name: string;
  company_name?: string;
  invite_code?: string;
  account_type: "FOP" | "Company";
  workspace_name: string;
};

type AuthState = {
  session: Session | null;
  setSession: Dispatch<SetStateAction<Session | null>>;
  loading: boolean;
  connectionError: string;
  connect: () => void;
  refresh: () => Promise<Session>;
  login: (email: string, password: string) => Promise<void>;
  register: (input: Registration) => Promise<void>;
  guest: () => Promise<void>;
  logout: () => Promise<void>;
};
const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [connectionError, setConnectionError] = useState("");
  const epoch = useRef(0);
  const establish = useCallback((next: Session) => {
    epoch.current += 1;
    setAccessToken(next.access_token || null);
    setSession(next);
    setConnectionError("");
    if (
      ["/login", "/register", "/dashboard", "/products"].includes(
        location.pathname,
      )
    ) {
      history.replaceState(null, "", "/" + (location.hash || "#products"));
      window.dispatchEvent(new PopStateEvent("popstate"));
    }
  }, []);
  const refresh = useCallback(async () => {
    const started = epoch.current;
    const next = parseAuthSession(await request<unknown>("/auth/me"));
    if (started === epoch.current) {
      if (next.access_token) setAccessToken(next.access_token);
      setSession(next);
    }
    return next;
  }, []);
  const connect = useCallback(() => {
    const started = epoch.current;
    setLoading(true);
    setConnectionError("");
    refresh()
      .catch((cause) => {
        if (started !== epoch.current) return;
        if (cause instanceof ApiError && cause.status === 401) {
          setAccessToken(null);
          setSession(null);
        } else setConnectionError((cause as Error).message);
      })
      .finally(() => {
        if (started === epoch.current) setLoading(false);
      });
  }, [refresh]);
  useEffect(connect, [connect]);
  useEffect(() => {
    if (
      session &&
      ["/login", "/register", "/dashboard", "/products"].includes(
        location.pathname,
      )
    ) {
      history.replaceState(null, "", "/" + (location.hash || "#products"));
      window.dispatchEvent(new PopStateEvent("popstate"));
    }
  }, [session]);
  useEffect(() => {
    const expired = () => {
      epoch.current += 1;
      setAccessToken(null);
      setSession(null);
      setLoading(false);
      toast.error("Сесія завершена. Увійдіть знову");
    };
    window.addEventListener("session-expired", expired);
    return () => window.removeEventListener("session-expired", expired);
  }, []);
  return (
    <AuthContext.Provider
      value={{
        session,
        setSession,
        loading,
        connectionError,
        connect,
        refresh,
        login: async (email, password) =>
          establish(
            parseAuthSession(
              await authRequest<unknown>(
                "/login",
                json("POST", { email, password }),
              ),
              true,
            ),
          ),
        register: async (input) =>
          {
            const result = await authRequest<unknown & { email?: string; dev_verification_code?: string }>(
              "/register",
              json("POST", input),
            );
            const email = result.email || input.email;
            if (typeof sessionStorage !== "undefined") {
              if ((result as { dev_verification_code?: string }).dev_verification_code) {
                sessionStorage.setItem("pcm_dev_verification_code", String((result as { dev_verification_code?: string }).dev_verification_code));
              }
            }
            location.hash = `#/verify-email?email=${encodeURIComponent(email)}`;
          },
        guest: async () =>
          establish(
            parseAuthSession(
              await request<unknown>("/auth/guest", json("POST")),
            ),
          ),
        logout: async () => {
          await request("/auth/logout", json("POST"));
          epoch.current += 1;
          setAccessToken(null);
          setSession(null);
          localStorage.removeItem("active-workspace");
        },
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("AuthProvider is missing");
  return context;
}
