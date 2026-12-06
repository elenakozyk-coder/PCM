import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { workerApi } from "../../api";
import type { WorkerSession } from "../../types";

type WorkerAuthState = {
  session: WorkerSession | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
};

const WorkerAuthContext = createContext<WorkerAuthState | null>(null);

export function WorkerAuthProvider({
  workspaceId,
  children,
}: {
  workspaceId: string;
  children: ReactNode;
}) {
  const [session, setSession] = useState<WorkerSession | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const expire = () => setSession(null);
    window.addEventListener("worker-session-expired", expire);

    workerApi.me()
      .then((current) => {
        if (active && current.workspace.id === workspaceId) setSession(current);
      })
      .catch(() => {
        if (active) setSession(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      window.removeEventListener("worker-session-expired", expire);
    };
  }, [workspaceId]);

  const login = useCallback(async (email: string, password: string) => {
    await workerApi.login(email, password, workspaceId);
    setSession(await workerApi.me());
  }, [workspaceId]);

  const logout = useCallback(async () => {
    await workerApi.logout();
    setSession(null);
  }, []);

  return (
    <WorkerAuthContext.Provider value={{ session, loading, login, logout }}>
      {children}
    </WorkerAuthContext.Provider>
  );
}

export function useWorkerAuth() {
  const context = useContext(WorkerAuthContext);
  if (!context) throw new Error("useWorkerAuth must be used within WorkerAuthProvider");
  return context;
}
