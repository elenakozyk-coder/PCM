import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowRight,
  BookOpen,
  Boxes,
  ChevronDown,
  CreditCard,
  FileClock,
  LayoutGrid,
  LogOut,
  Menu,
  Moon,
  Plus,
  Settings as SettingsIcon,
  ShieldCheck,
  Sun,
  Trophy,
  Users,
  PlugZap,
  Truck,
} from "lucide-react";
import { Toaster, default as toast } from "react-hot-toast";
import { json, request } from "./api";
import { Auth } from "./Auth";
import { BetaGate } from "./BetaGate";
import { EmailVerificationPage } from "./EmailVerificationPage";
import { WorkerApp } from "./worker/WorkerApp";
import { AuthProvider, useAuth } from "./AuthContext";
import { ProtectedRoute } from "./ProtectedRoute";
import { Library, Spinner } from "./components";
import { ExportDrawer } from "./ExportDrawer";
import { Products } from "./Products";
import { Settings } from "./Settings";
import { Logs } from "./Logs";
import { Billing } from "./Billing";
import { Copilot } from "./Copilot";
import { WorkspaceModal } from "./WorkspaceModal";
import { useTheme } from "./useTheme";
import { Achievements } from "./Achievements";
import { Mascot } from "./Mascot";
import { MobileWarning } from "./MobileWarning";
import { WorkspaceLockScreen } from "./WorkspaceLockScreen";
import { useWorkspaceSafety, type RecoveryLink } from "./workspaceSafety";
import { showError } from "./notices";
import { can } from "./permissions";
import { Administration } from "./Administration";
import { Integrations } from "./Integrations";
import { OnboardingSurveyModal } from "./OnboardingSurveyModal";
import { simulatedRoles, type SimulatedRole } from "./roleSimulator";
import type { Route, Session, Workspace } from "./types";

const routes: { id: Route; label: string; icon: typeof Boxes }[] = [
  { id: "products", label: "Каталог товарів", icon: LayoutGrid },
  { id: "admin", label: "Кабінет керування", icon: Users },
  { id: "integrations", label: "Інтеграції", icon: PlugZap },
  { id: "logs", label: "Журнал операцій", icon: FileClock },
  { id: "achievements", label: "Досягнення", icon: Trophy },
  { id: "library", label: "Бібліотека знань", icon: BookOpen },
  { id: "billing", label: "Тариф і підписка", icon: CreditCard },
  { id: "settings", label: "Налаштування", icon: SettingsIcon },
  { id: "worker", label: "Портал пакера", icon: Truck },
];
const hashRoute = (): Route => {
  const hash = location.hash.replace(/^#\/?/, "");
  if (hash.startsWith("verify-email")) return "verify-email";
  const route = hash === "dashboard" ? "products" : hash;
  return routes.some((r) => r.id === route) ? (route as Route) : "products";
};

// ---- Sparky Mascot Badge with 3 vector poses ----
function SparkyBadge() {
  const [poseIndex, setPoseIndex] = useState(() => {
    if (typeof window === "undefined") return 0;
    const stored = localStorage.getItem("sparky-pose");
    return stored ? parseInt(stored, 10) : 0;
  });

  const poses = [
    // wave pose
    (
      <svg viewBox="0 0 48 48" fill="none" aria-hidden="true" className="w-10 h-10 shrink-0">
        <circle cx="24" cy="34" r="10" fill="#06b6d4" stroke="#0f172a" strokeWidth="1.5" />
        <path d="M24 28v-10" stroke="#0f172a" strokeWidth="2.5" strokeLinecap="round" />
        <path d="M18 22h12" stroke="#0f172a" strokeWidth="2.5" strokeLinecap="round" />
        <path d="M14 26h4" stroke="#0f172a" strokeWidth="2" strokeLinecap="round" />
        <path d="M30 26h4" stroke="#0f172a" strokeWidth="2" strokeLinecap="round" />
        <circle cx="21" cy="32" r="1" fill="#0f172a" />
        <circle cx="27" cy="32" r="1" fill="#0f172a" />
        <path d="M21 36h6" stroke="#0f172a" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    ),
    // wink pose
    (
      <svg viewBox="0 0 48 48" fill="none" aria-hidden="true" className="w-10 h-10 shrink-0">
        <circle cx="24" cy="34" r="10" fill="#06b6d4" stroke="#0f172a" strokeWidth="1.5" />
        <ellipse cx="21" cy="31" rx="2.5" ry="1.5" fill="#0f172a" />
        <path d="M27.5 30.5c1.5-0.5 2.5-1.5 2.5-2.5" stroke="#0f172a" strokeWidth="2" strokeLinecap="round" />
        <path d="M18 36h8" stroke="#0f172a" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    ),
    // zoom pose
    (
      <svg viewBox="0 0 48 48" fill="none" aria-hidden="true" className="w-10 h-10 shrink-0">
        <circle cx="24" cy="34" r="10" fill="#06b6d4" stroke="#0f172a" strokeWidth="1.5" />
        <path d="M24 28v-8" stroke="#0f172a" strokeWidth="2.5" strokeLinecap="round" />
        <path d="M16 24h16" stroke="#0f172a" strokeWidth="2.5" strokeLinecap="round" />
        <path d="M20 20h8" stroke="#0f172a" strokeWidth="2" strokeLinecap="round" />
        <path d="M20 28h8" stroke="#0f172a" strokeWidth="2" strokeLinecap="round" />
        <circle cx="24" cy="34" r="5" stroke="#0f172a" strokeWidth="1.5" strokeDasharray="2 3" />
      </svg>
    ),
  ];

  useEffect(() => {
    const interval = setInterval(() => {
      setPoseIndex((prev) => {
        const next = (prev + 1) % 3;
        localStorage.setItem("sparky-pose", String(next));
        return next;
      });
    }, 8000);
    return () => clearInterval(interval);
  }, []);

  return (
    <button
      className="sparky-badge relative p-1 rounded-full hover:bg-cyan-500/10 transition-colors"
      aria-label={`Sparky mascot — ${["wave", "wink", "zoom"][poseIndex]} pose`}
      onClick={() => {
        const next = (poseIndex + 1) % 3;
        setPoseIndex(next);
        localStorage.setItem("sparky-pose", String(next));
      }}
    >
      {poses[poseIndex]}
      <span className="absolute -top-1 -right-1 w-3 h-3 bg-cyan-400 rounded-full opacity-0 hover:opacity-100 transition-opacity" />
    </button>
  );
}

export function App({
  initialRecovery = null,
}: {
  initialRecovery?: RecoveryLink | null;
}) {
  const [betaUnlocked, setBetaUnlocked] = useState(
    () => sessionStorage.getItem("pcm_beta_unlocked") === "true",
  );

  if (!betaUnlocked) {
    return <BetaGate onUnlock={() => setBetaUnlocked(true)} />;
  }

  return (
    <AuthProvider>
      <WorkspaceApp initialRecovery={initialRecovery} />
    </AuthProvider>
  );
}

function WorkspaceApp({ initialRecovery }: { initialRecovery: RecoveryLink | null }) {
  const [recovery, setRecovery] = useState(initialRecovery);
  const {
    session,
    setSession,
    loading,
    connectionError,
    connect,
    refresh,
    logout: endSession,
  } = useAuth();
  const [workspaceId, setWorkspaceId] = useState(
    localStorage.getItem("active-workspace") || "",
  );
  const [route, setRoute] = useState<Route>(hashRoute());
  const [dark, setDark] = useTheme();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [drawer, setDrawer] = useState(false);
  const [newWorkspace, setNewWorkspace] = useState(false);
  const workspaceOpener = useRef<HTMLElement | null>(null);
  const [menu, setMenu] = useState(false);
  const [simulatedRole, setSimulatedRole] = useState<SimulatedRole>("owner");
  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const navigate = useCallback((next: Route) => {
    location.hash = next;
    setRoute(next);
    setMenu(false);
  }, []);
  useEffect(() => {
    const changed = () => setRoute(hashRoute());
    window.addEventListener("hashchange", changed);
    window.addEventListener("popstate", changed);
    return () => {
      window.removeEventListener("hashchange", changed);
      window.removeEventListener("popstate", changed);
    };
  }, []);
  useEffect(() => {
    if (!menu) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [menu]);
  useEffect(() => {
    if (!session) {
      setSelected(new Set());
      setDrawer(false);
      setNewWorkspace(false);
    }
  }, [session]);
  useEffect(() => {
    setSelected(new Set());
    setDrawer(false);
  }, [workspaceId]);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key === "Enter" &&
        selected.size &&
        route === "products" &&
        !document.querySelector('[role="dialog"]')
      ) {
        event.preventDefault();
        (document.activeElement as HTMLElement)?.blur();
        window.dispatchEvent(new Event("catalog-export"));
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [selected, route]);
  const workspace =
    session?.workspaces.find((w) => w.id === workspaceId) ||
    session?.workspaces[0];
  const safety = useWorkspaceSafety(workspace, session?.user);
  const locked = !!safety.state?.locked;
  useEffect(() => {
    if (
      recovery &&
      session?.workspaces.some((item) => item.id === recovery.workspace_id)
    )
      setWorkspaceId(recovery.workspace_id);
  }, [session?.user.id, recovery]);
  useEffect(() => {
    if (locked) {
      setDrawer(false);
      setSelected(new Set());
    }
  }, [locked]);
  useEffect(() => {
    if (workspace && workspace.id !== workspaceId) setWorkspaceId(workspace.id);
  }, [workspace?.id, workspaceId]);
  function closeWorkspace() {
    setNewWorkspace(false);
    const opener = workspaceOpener.current;
    requestAnimationFrame(() => {
      if (
        opener?.isConnected &&
        !document.querySelector('[role="dialog"][aria-modal="true"]')
      )
        opener.focus();
    });
  }
  async function logout() {
    try {
      await endSession();
      setSelected(new Set());
      setDrawer(false);
      setNewWorkspace(false);
    } catch (e) {
      showError(e);
    }
  }
  async function finishOnboarding() {
    setOnboardingBusy(true);
    try {
      setSession(
        await request<Session>("/auth/onboarding/complete", json("POST")),
      );
      navigate("products");
    } catch (e) {
      showError(e);
    } finally {
      setOnboardingBusy(false);
    }
  }
  const toaster = (
    <Toaster
      position="top-right"
      containerStyle={{ top: drawer ? 104 : 16 }}
      toastOptions={{
        duration: 4500,
        style: {
          background: "var(--panel)",
          color: "var(--ink)",
          border: "1px solid var(--line)",
          borderRadius: 12,
          fontSize: 13,
        },
      }}
    />
  );
  if (loading)
    return (
      <div className="min-h-screen grid place-items-center">
        <div className="flex gap-3 text-muted">
          <Spinner /> Відкриваємо ваш простір…
        </div>
        {toaster}
      </div>
    );
  if (connectionError)
    return (
      <div className="min-h-screen grid place-items-center p-6">
        {toaster}
        <div className="panel p-8 max-w-lg">
          <div className="section-kicker">SKU PRIM</div>
          <h1 className="text-xl font-semibold mt-3">
            Не вдалося завантажити простір
          </h1>
          <p role="alert" className="text-sm text-muted mt-3">
            {connectionError}
          </p>
          <p className="text-xs text-muted mt-4">
            Для локального запуску відкрийте start-local.cmd у папці проєкту й
            залиште вікно сервера відкритим.
          </p>
          <button className="btn-primary mt-6" onClick={connect}>
            Повторити підключення
          </button>
        </div>
      </div>
    );

  if (route === "verify-email")
    return <><EmailVerificationPage />{toaster}</>;

  if (!session || !workspace)
    return (
      <>
        {toaster}
        <ProtectedRoute fallback={<Auth />}>{null}</ProtectedRoute>
      </>
    );
  const gated = !session.user.onboarded;
  const currentTitle = gated
    ? "Знайомство з платформою"
    : routes.find((r) => r.id === route)?.label;
  const limit = session.user.is_guest
    ? 25
    : workspace.plan === "PRO"
      ? 30000
      : workspace.plan === "STANDARD"
        ? 12000
        : 5000;
  return (
    <div className="app-layout">
      {toaster}
      {gated && (
        <OnboardingSurveyModal onComplete={finishOnboarding} busy={onboardingBusy} />
      )}
      {!locked && <MobileWarning />}
      {menu && (
        <button
          aria-label="Закрити меню"
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-30 lg:hidden"
          onClick={() => setMenu(false)}
        />
      )}
      <aside className={`sidebar ${menu ? "mobile-open" : ""}`}>
        <a
          className="sidebar-brand flex items-center gap-3"
          href="#products"
          aria-label="PCM Enterprise — каталог"
        >
          <span className="logo-mark">
            <Boxes size={22} />
          </span>
          <span className="brand-wordmark">
            PCM<span className="text-brand">.</span>
            <small>ENTERPRISE</small>
          </span>
        </a>
        <div className="px-3 section-kicker text-[9px] mb-3">
          РОБОЧИЙ ПРОСТІР
        </div>
        <div className="workspace-picker">
          <span className="workspace-avatar">
            {workspace.name.slice(0, 1).toUpperCase()}
          </span>
          <select
            aria-label="Робочий простір"
            value={workspace.id}
            onChange={(e) => {
              setWorkspaceId(e.target.value);
              localStorage.setItem("active-workspace", e.target.value);
            }}
          >
            {session.workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          <ChevronDown size={13} />
        </div>
        <button
          className="text-xs text-muted flex items-center gap-2 px-3 py-3 mb-5 hover:text-brand"
          onClick={(event) => {
            workspaceOpener.current = event.currentTarget;
            setNewWorkspace(true);
          }}
        >
          <Plus size={13} /> Додати простір
        </button>
        <nav aria-label="Основна навігація" className="space-y-1">
          {routes.map((item) => {
            const isWorkerPortal = item.id === "worker";
            const canAccessWorker = isWorkerPortal
              ? !session.user.is_guest &&
                ["owner", "admin", "manager", "packer", "viewer"].includes(workspace.role || "")
              : true;
            if (isWorkerPortal && !canAccessWorker) return null;
            return (
              <button
                key={item.id}
                className={`nav-link ${(!gated && route === item.id) || (gated && item.id === "library") ? "active" : ""}`}
                disabled={
                  (gated && item.id !== "library") ||
                  (item.id === "logs" && !can(workspace, "products:export")) ||
                  (isWorkerPortal && !canAccessWorker)
                }
                onClick={() => navigate(item.id)}
              >
                <item.icon size={18} />
                {item.label}
                {item.id === "products" && (
                  <span className="ml-auto text-[10px] opacity-60">
                    {workspace.product_count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <div className="mt-auto pt-8">
          <div className="usage-panel">
            <div className="flex justify-between text-xs">
              <strong>
                {session.user.is_guest ? "Пробний простір" : workspace.plan}
              </strong>
              <span className="text-muted">
                {Math.round((workspace.product_count / limit) * 100)}%
              </span>
            </div>
            <div className="progress-track my-3">
              <div
                style={{
                  width: `${Math.min(100, (workspace.product_count / limit) * 100)}%`,
                }}
              />
            </div>
            <p className="text-[10px] text-muted">
              {workspace.product_count.toLocaleString("uk-UA")} /{" "}
              {limit.toLocaleString("uk-UA")} SKU
            </p>
            <button
              className="text-xs text-brand font-semibold mt-3 flex items-center gap-1"
              disabled={gated}
              onClick={() => navigate("billing")}
            >
              Переглянути тарифи <ArrowRight size={12} />
            </button>
          </div>
          <div className="flex gap-3 items-center border-t border-slate-100 dark:border-slate-800 pt-5 mt-5 px-1">
            <SparkyBadge />
            <span className="user-avatar">
              {session.user.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1">
              <strong className="block text-xs truncate">
                {session.user.name}
              </strong>
              <span className="block text-[10px] text-muted truncate mt-1">
                {session.user.is_guest
                  ? "Тимчасовий доступ"
                  : session.user.email}
              </span>
            </span>
            <button
              className="icon-btn text-muted"
              aria-label="Вийти"
              onClick={logout}
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div className="flex items-center gap-3">
            <button
              className="icon-btn lg:hidden"
              aria-label="Відкрити меню"
              onClick={() => setMenu(true)}
            >
              <Menu size={20} />
            </button>
            <span className="text-xs text-muted hidden xl:inline">
              Робочий простір
            </span>
            <span className="text-xs text-muted hidden sm:inline">/</span>
            <span className="text-xs font-medium">{currentTitle}</span>
          </div>
          <div className="flex items-center gap-4">
            <label
              className="role-switcher"
              title="Змінює лише демонстраційні права в Кабінеті керування"
            >
              <ShieldCheck size={15} className="text-brand" />
              <span className="role-switcher-label">
                Увійти як:<small>Симулятор</small>
              </span>
              <select
                aria-label="Увійти як — симулятор ролей"
                value={simulatedRole}
                onChange={(event) =>
                  setSimulatedRole(event.target.value as SimulatedRole)
                }
              >
                {(["owner", "deputy", "moderator", "admin"] as const).map(
                  (value) => (
                    <option key={value} value={value}>
                      {simulatedRoles[value]}
                    </option>
                  ),
                )}
              </select>
            </label>
            <span className="topbar-presence hidden sm:flex gap-1.5 items-center text-[11px] text-muted">
              <span
                className={`h-1.5 w-1.5 rounded-full ${locked ? "bg-black dark:bg-white" : "bg-emerald-500"}`}
              />{" "}
              {locked
                ? "Простір заблоковано"
                : session.user.is_guest
                  ? "Пробний доступ · 2 години"
                  : "Ваш простір активний"}
            </span>
            <button
              className="icon-btn"
              aria-label={
                dark ? "Увімкнути світлу тему" : "Увімкнути темну тему"
              }
              onClick={() => setDark(!dark)}
            >
              {dark ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <span className="user-avatar topbar-avatar w-8 h-8 text-xs">
              {session.user.name.slice(0, 1).toUpperCase()}
            </span>
          </div>
        </header>
        <main className="workspace-content">
          <div className="route-view" key={`${workspace.id}:${route}`}>
            {!gated && !locked && (
              <Mascot route={route} workspace={workspace} user={session.user} />
            )}
            {locked && safety.state ? (
              <WorkspaceLockScreen
                key={workspace.id}
                workspace={workspace}
                state={safety.state}
                recovery={recovery}
                onRefresh={safety.refresh}
                onState={(next) => {
                  safety.setState(next);
                  if (!next.locked) {
                    setRecovery(null);
                    void refresh().catch(showError);
                  }
                }}
              />
            ) : gated || route === "library" ? (
              <Library
                onComplete={gated ? finishOnboarding : undefined}
                busy={onboardingBusy}
              />
            ) : route === "products" ? (
              <Products
                key={workspace.id}
                user={session.user}
                workspace={workspace}
                selected={selected}
                setSelected={setSelected}
                onExport={() => setDrawer(true)}
                onUsage={() => refresh().catch((e) => showError(e))}
              />
            ) : route === "admin" ? (
              <Administration
                role={simulatedRole}
                workspace={workspace}
                user={session.user}
                onChange={() => {
                  void refresh().catch(showError);
                }}
              />
            ) : route === "integrations" ? (
              <Integrations workspace={workspace} user={session.user} />
            ) : route === "achievements" ? (
              <Achievements
                key={workspace.id}
                workspace={workspace}
                user={session.user}
                onChange={() => {
                  void refresh().catch(showError);
                }}
              />
            ) : route === "billing" ? (
              <Billing
                key={workspace.id}
                workspace={workspace}
                user={session.user}
                onChange={(current) =>
                  setSession((previous) =>
                    previous
                      ? {
                          ...previous,
                          workspaces: previous.workspaces.map((item) =>
                            item.id === workspace.id
                              ? {
                                  ...item,
                                  plan: current.plan,
                                  mcp_enabled: current.mcp_enabled,
                                  product_count: current.used,
                                }
                              : item,
                          ),
                        }
                      : previous,
                  )
                }
              />
            ) : route === "settings" ? (
              <Settings
                key={workspace.id}
                workspace={workspace}
                user={session.user}
                dark={dark}
                onTheme={setDark}
                onProfileChange={() => refresh().catch((e) => showError(e))}
              />
            ) : route === "worker" ? (
              <WorkerApp key={workspace.id} workspaceId={workspace.id} />
            ) : !can(workspace, "products:export") ? (
              <p role="status" className="panel p-6 text-sm">
                Журнал операцій доступний Owner і Manager. Каталог та ручне
                редагування доступні у вашій ролі.
              </p>
            ) : (
              <Logs key={workspace.id} workspace={workspace} />
            )}
          </div>
        </main>
        <footer className="workspace-footer">
          <span>PCM Enterprise · Один каталог. Усі ваші канали.</span>
          <span className="flex items-center gap-1.5">
            <ShieldCheck size={12} /> Перевіряйте AI-дані перед публікацією
          </span>
        </footer>
      </div>
      {drawer && !locked && (
        <ExportDrawer
          workspace={workspace}
          user={session.user}
          selected={selected}
          onClose={() => setDrawer(false)}
        />
      )}{" "}
      {newWorkspace && (
        <WorkspaceModal
          guest={session.user.is_guest}
          onClose={closeWorkspace}
          onRefresh={async () => {
            await refresh();
            closeWorkspace();
          }}
          onCreated={async (id) => {
            const fresh = await refresh();
            if (!fresh.workspaces.some((item) => item.id === id))
              throw new Error("Створений простір ще не доступний");
            localStorage.setItem("active-workspace", id);
            setWorkspaceId(id);
            setNewWorkspace(false);
            navigate("products");
          }}
        />
      )}
      {!gated && !locked && (
        <Copilot
          key={workspace.id}
          workspace={workspace}
          user={session.user}
          route={route}
          blocked={drawer || newWorkspace}
          onNavigate={navigate}
          onWorkspace={(opener) => {
            workspaceOpener.current = opener;
            setNewWorkspace(true);
          }}
        />
      )}
    </div>
  );
}


