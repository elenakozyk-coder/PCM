import { NavLink } from "react-router-dom";
import type { ReactNode } from "react";
import {
  BarChart2,
  Box,
  Home,
  LogOut,
  Package,
  PackageSearch,
  Printer,
  ScanBarcode,
  Truck,
  User,
} from "lucide-react";
import { showError } from "../notices";
import type { WorkerSession } from "../types";

const navItems = [
  { path: "/dashboard", label: "Дашборд", icon: Home },
  { path: "/orders", label: "Замовлення", icon: Package },
  { path: "/orders/pack", label: "Упаковка", icon: Box },
  { path: "/labels", label: "Етикетки", icon: Printer },
  { path: "/products", label: "Товари", icon: PackageSearch },
  { path: "/scanner", label: "Сканер", icon: ScanBarcode },
  { path: "/stock", label: "Склад", icon: Truck },
  { path: "/audit", label: "Аудіт", icon: BarChart2 },
] as const;

interface WorkerLayoutProps {
  user: WorkerSession["user"];
  role: WorkerSession["role"];
  onLogout: () => Promise<void>;
  children: ReactNode;
}

export function WorkerLayout({ user, role, onLogout, children }: WorkerLayoutProps) {
  return (
    <div className="min-h-screen bg-slate-900 text-white flex">
      <aside className="w-64 bg-slate-800/90 border-r border-slate-700 flex flex-col hidden lg:flex">
        <div className="p-6 border-b border-slate-700">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-cyan-500/20 flex items-center justify-center">
              <Box size={20} className="text-cyan-400" />
            </div>
            <div>
              <h1 className="font-bold text-lg">Worker Portal</h1>
              <p className="text-xs text-slate-400">Портал пакера</p>
            </div>
          </div>
        </div>

        <nav className="flex-1 p-4 space-y-1 overflow-y-auto" aria-label="Основна навігація">
          {navItems.map((item) => (
            <NavLink
              key={item.path}
              to={item.path}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                  isActive
                    ? "bg-cyan-500/20 text-cyan-300"
                    : "text-slate-300 hover:text-white hover:bg-slate-700/50"
                }`
              }
            >
              <item.icon size={18} aria-hidden="true" />
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="p-4 border-t border-slate-700">
          <div className="flex items-center gap-3 px-3 py-2 text-sm">
            <div className="w-8 h-8 rounded-full bg-slate-700 flex items-center justify-center">
              <User size={16} className="text-slate-400" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-medium truncate">{user.name || user.email}</p>
              <p className="text-xs text-slate-400 capitalize">{role}</p>
            </div>
          </div>
          <button
            onClick={() => void onLogout().catch(showError)}
            className="w-full mt-3 flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium text-slate-300 hover:text-red-400 hover:bg-slate-700/50 transition-colors"
          >
            <LogOut size={18} />
            Вийти
          </button>
        </div>
      </aside>

      <main className="flex-1 flex flex-col min-w-0">
        <header className="lg:hidden h-16 bg-slate-800/90 border-b border-slate-700 flex items-center justify-between px-4">
          <h1 className="font-bold text-lg">Worker Portal</h1>
        </header>
        <div className="flex-1 overflow-auto p-4 lg:p-8">
          {children}
        </div>
      </main>
    </div>
  );
}
