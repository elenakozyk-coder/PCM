import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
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
  Search,
} from "lucide-react";
import { Toaster, default as toast } from "react-hot-toast";
import { json, request } from "./api";
import { Auth } from "./Auth";
import { BetaGate } from "./BetaGate";
import { EmailVerificationPage } from "./EmailVerificationPage";
import { AuthProvider, useAuth } from "./AuthContext";
import { Library, Spinner } from "./components";
import { ExportDrawer } from "./ExportDrawer";
import { Products } from "./Products";
import { Inventory } from "./Inventory";
import { Settings } from "./Settings";
import { Logs } from "./Logs";
import { Billing } from "./Billing";
import { Copilot } from "./Copilot";
import { WorkspaceModal } from "./WorkspaceModal";
import { useTheme } from "./useTheme";
import { Achievements } from "./Achievements";
import { Mascot } from "./Mascot";
import { WorkspaceLockScreen } from "./WorkspaceLockScreen";
import { useWorkspaceSafety, type RecoveryLink } from "./workspaceSafety";
import { OpenRouterProvider } from "./OpenRouterContext";
import { showError } from "./notices";
import { can } from "./permissions";
import { Administration } from "./Administration";
import { Integrations } from "./Integrations";
import { OnboardingSurveyModal } from "./OnboardingSurveyModal";
import { simulatedRoles, type SimulatedRole } from "./roleSimulator";
import type { Card, Route, Session, Workspace } from "./types";
import { betaUnlocked as hasBetaAccess, PCM_STORAGE_KEYS } from "./storageKeys";
import { CommandPalette } from "./CommandPalette";
import { useGlobalCommandShortcut } from "./useGlobalCommandShortcut";
import { ForgotPasswordPage, ResetPasswordPage } from "./PasswordResetPages";
import { AcceptInvitePage } from "./AcceptInvitePage";

const routes: { id: Route; label: string; icon: typeof Boxes }[] = [
  { id: "dashboard", label: "Дашборд", icon: LayoutGrid },
  { id: "products", label: "Каталог товарів", icon: LayoutGrid },
  { id: "inventory", label: "Склади та залишки", icon: Boxes },
  { id: "admin", label: "Кабінет керування", icon: Users },
  { id: "integrations", label: "Інтеграції", icon: PlugZap },
  { id: "logs", label: "Журнал операцій", icon: FileClock },
  { id: "achievements", label: "Досягнення", icon: Trophy },
  { id: "library", label: "Бібліотека знань", icon: BookOpen },
  { id: "billing", label: "Тариф і підписка", icon: CreditCard },
  { id: "settings", label: "Налаштування", icon: SettingsIcon },
];
function appRoute(path: string): Route {
  const route = path.replace(/^\//, "");
  if (["", "login", "register", "oauth/callback"].includes(route)) return "products";
  if (route === "marketplaces") return "integrations";
  if (route === "team") return "admin";
  return routes.find((item) => item.id === route)?.id ?? "not-found";
}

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
  const { pathname, search } = useLocation();
  const [betaUnlocked, setBetaUnlocked] = useState(hasBetaAccess);
  const unlock = useCallback(() => {
    setBetaUnlocked(true);
    const pendingHash = sessionStorage.getItem(PCM_STORAGE_KEYS.PENDING_DEEP_LINK);
    if (pendingHash) {
      sessionStorage.removeItem(PCM_STORAGE_KEYS.PENDING_DEEP_LINK);
      if (pendingHash !== window.location.hash) {
        window.location.hash = pendingHash;
      }
    }
  }, []);

  // Public route: email verification must remain reachable even while the
  // closed beta gate is locked, so unauthenticated visitors can finish
  // token verification without being redirected to login.
  if (
    pathname === "/verify-email" ||
    (!window.location.hash && (window.location.pathname === "/verify-email" || window.location.pathname === "/verify"))
  ) {
    return <><EmailVerificationPage key={location.hash || location.search} /><Toaster /></>;
  }
  if (pathname === "/forgot-password") return <ForgotPasswordPage key={search} />;
  if (pathname === "/reset-password") return <><ResetPasswordPage key={search} /><Toaster /></>;
  if (pathname === "/accept-invite") return <><AcceptInvitePage key={search} onJoined={unlock} /><Toaster /></>;

  return (
    <AuthProvider>
      <BetaAccessGate betaUnlocked={betaUnlocked} onUnlock={unlock} initialRecovery={initialRecovery} />
    </AuthProvider>
  );
}

function BetaAccessGate({ betaUnlocked, onUnlock, initialRecovery }: {
  betaUnlocked: boolean;
  onUnlock: () => void;
  initialRecovery: RecoveryLink | null;
}) {
  const { session, loading } = useAuth();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const existingLogin = pathname === "/login" && (params.get("existing") === "1" || params.has("google_error"));
  if (!betaUnlocked && !session && !existingLogin && pathname !== "/oauth/callback") {
    if (loading) return <div className="min-h-screen grid place-items-center"><Spinner /></div>;
    return <BetaGate onUnlock={onUnlock} onExistingAccount={() => {
      sessionStorage.removeItem(PCM_STORAGE_KEYS.PENDING_DEEP_LINK);
      navigate("/login?existing=1");
    }} />;
  }
  return <WorkspaceApp initialRecovery={initialRecovery} betaUnlocked={betaUnlocked} />;
}

function WorkspaceApp({ initialRecovery, betaUnlocked }: { initialRecovery: RecoveryLink | null; betaUnlocked: boolean }) {
  const location = useLocation();
  const navigateTo = useNavigate();
  const route = appRoute(location.pathname);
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
    localStorage.getItem(PCM_STORAGE_KEYS.ACTIVE_WORKSPACE) || "",
  );
  const [dark, setDark] = useTheme();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [drawer, setDrawer] = useState(false);
  const [knownVersions, setKnownVersions] = useState<Record<string, number>>(
    {},
  );
  const [exportVersions, setExportVersions] = useState<
    Record<string, number>
  >({});
  const [newWorkspace, setNewWorkspace] = useState(false);
  const workspaceOpener = useRef<HTMLElement | null>(null);
  const [menu, setMenu] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [editorRequest, setEditorRequest] = useState<{ workspaceId: string; card?: Card }>();
  const [simulatedRole, setSimulatedRole] = useState<SimulatedRole>("owner");
  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const rememberVersions = useCallback((versions: Record<string, number>) => {
    setKnownVersions((previous) => ({ ...previous, ...versions }));
  }, []);
  const navigate = useCallback((next: Route) => {
    navigateTo(`/${next}`);
  }, [navigateTo]);
  useEffect(() => {
    setMenu(false);
  }, [location.pathname]);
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
      setKnownVersions({});
      setExportVersions({});
      setNewWorkspace(false);
    }
  }, [session]);
  useEffect(() => {
    setSelected(new Set());
    setDrawer(false);
    setKnownVersions({});
    setExportVersions({});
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
  const commandAvailable = !!session?.user.onboarded && safety.ready && !locked;
  useGlobalCommandShortcut(commandAvailable, setCommandOpen);
  useEffect(() => {
    if (session && ["/login", "/register", "/oauth/callback"].includes(location.pathname)) {
      navigateTo("/dashboard", { replace: true });
    }
    if (!loading && !connectionError && !session && !["/login", "/register", "/verify-email"].includes(location.pathname)) {
      const legacyRegister = !window.location.hash && window.location.pathname === "/register";
      navigateTo(legacyRegister ? "/register" : "/login", { replace: true });
    }
  }, [connectionError, loading, location.pathname, navigateTo, session]);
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
      setExportVersions({});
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
          maxWidth: "min(350px, calc(100vw - 32px))",
          overflowWrap: "anywhere",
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

  if (!session || !workspace)
    return (
      <>
        {toaster}
        <Auth allowBetaFeatures={betaUnlocked} />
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
    <OpenRouterProvider key={session.user.id + ":" + workspace.id} workspace={workspace} user={session.user}>
    <div className="app-layout">
      {toaster}
      {gated && (
        <OnboardingSurveyModal onComplete={finishOnboarding} busy={onboardingBusy} />
      )}
      {menu && (
        <button
          aria-label="Закрити меню"
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40 md:hidden"
          onClick={() => setMenu(false)}
        />
      )}
      <aside className={`sidebar ${menu ? "mobile-open" : ""}`}>
        <a
          className="sidebar-brand flex items-center gap-3"
          href="#/products"
          aria-label="PCM Enterprise — каталог"
          onClick={() => setMenu(false)}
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
              localStorage.setItem(PCM_STORAGE_KEYS.ACTIVE_WORKSPACE, e.target.value);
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
          disabled={!safety.ready || locked}
          onClick={(event) => {
            workspaceOpener.current = event.currentTarget;
            setNewWorkspace(true);
          }}
        >
          <Plus size={13} /> Додати простір
        </button>
        <nav aria-label="Основна навігація" className="space-y-1">
          {routes.map((item) => {
            return (
              <button
                key={item.id}
                className={`nav-link ${(!gated && route === item.id) || (gated && item.id === "library") ? "active" : ""}`}
                disabled={
                  (gated && item.id !== "library") ||
                  (!safety.ready && item.id !== "library") ||
                  (item.id === "logs" && !can(workspace, "products:export")) ||
                  (item.id === "inventory" && !can(workspace, "inventory:read"))
                }
                onClick={() => {
                  setMenu(false);
                  navigate(item.id);
                }}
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
              onClick={() => {
                setMenu(false);
                navigate("billing");
              }}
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
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <button
              className="icon-btn shrink-0 md:hidden"
              aria-label="Відкрити меню"
              aria-expanded={menu}
              onClick={() => setMenu(true)}
            >
              <Menu size={20} />
            </button>
            <span className="shrink-0 text-sm font-bold md:hidden">PCM</span>
            <span className="text-xs text-muted hidden xl:inline">
              Робочий простір
            </span>
            <span className="text-xs text-muted hidden sm:inline">/</span>
            <span className="truncate text-xs font-medium">{currentTitle}</span>
          </div>
          <div className="flex shrink-0 items-center gap-4">
            {commandAvailable && (
              <button className="icon-btn" type="button" aria-label="Швидкий пошук" onClick={() => setCommandOpen(true)}>
                <Search size={18} />
              </button>
            )}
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
        <main id="content" className="workspace-content">
          <div className="route-view" key={`${workspace.id}:${route}`}>
            {!gated && safety.ready && !locked && (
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
            ) : !safety.ready ? (
              <section
                className="panel mx-auto max-w-xl p-8 text-center"
                role="status"
                aria-live="polite"
              >
                <div className="section-kicker">ПЕРЕВІРКА ЗАХИСТУ</div>
                <h1 className="mt-3 text-xl font-semibold">
                  Перевіряємо безпеку робочого простору
                </h1>
                {safety.error ? (
                  <>
                    <p role="alert" className="mt-3 text-sm text-muted">
                      {safety.error}
                    </p>
                    <button
                      className="btn-primary mt-5"
                      onClick={() => void safety.refresh().catch(showError)}
                    >
                      Повторити перевірку
                    </button>
                  </>
                ) : (
                  <p className="mt-3 text-sm text-muted">
                    Приватні дані будуть доступні після підтвердження стану захисту.
                  </p>
                )}
              </section>
            ) : gated || route === "library" ? (
              <Library
                onComplete={gated ? finishOnboarding : undefined}
                busy={onboardingBusy}
              />
            ) : route === "products" || route === "dashboard" ? (
              <Products
                key={`${session.user.id}:${workspace.id}:${workspace.role}`}
                user={session.user}
                workspace={workspace}
                dashboard={route === "dashboard"}
                editorRequest={editorRequest?.workspaceId === workspace.id ? editorRequest : undefined}
                onEditorRequestHandled={() => setEditorRequest(undefined)}
                selected={selected}
                setSelected={setSelected}
                knownVersions={knownVersions}
                onVersionsChange={rememberVersions}
                onExport={(versions) => {
                  setExportVersions(versions);
                  setDrawer(true);
                }}
                onUsage={() => refresh().catch((e) => showError(e))}
              />
            ) : route === "inventory" ? (
              <Inventory key={workspace.id} workspace={workspace} />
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
            ) : route !== "logs" ? (
              <section className="panel p-6">
                <h1 className="text-xl font-semibold">Сторінку не знайдено</h1>
                <button className="btn-primary mt-4" onClick={() => navigate("products")}>Повернутися до каталогу</button>
              </section>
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
      {drawer && safety.ready && !locked && (
        <ExportDrawer
          workspace={workspace}
          user={session.user}
          selected={selected}
          versions={exportVersions}
          onClose={() => setDrawer(false)}
        />
      )}{" "}
      {newWorkspace && safety.ready && !locked && (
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
            localStorage.setItem(PCM_STORAGE_KEYS.ACTIVE_WORKSPACE, id);
            setWorkspaceId(id);
            setNewWorkspace(false);
            navigate("products");
          }}
        />
      )}
      {commandAvailable && commandOpen && (
        <CommandPalette
          key={`command:${workspace.id}`}
          workspace={workspace}
          userId={session.user.id}
          onClose={() => setCommandOpen(false)}
          onSelectProduct={(card) => {
            setEditorRequest({ workspaceId: workspace.id, card });
            navigate("products");
          }}
          onCreate={() => {
            setEditorRequest({ workspaceId: workspace.id });
            navigate("products");
          }}
        />
      )}
      {!gated && safety.ready && !locked && (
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
    </OpenRouterProvider>
  );
}


