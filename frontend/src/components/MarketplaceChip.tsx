import { CheckCircle, AlertCircle, MinusCircle } from "lucide-react";
import type { MarketplaceReadiness } from "../types";

interface MarketplaceChipProps {
  marketplace: string;
  readiness: MarketplaceReadiness;
  compact?: boolean;
}

function getMarketplaceIcon(code: string) {
  const icons: Record<string, string> = {
    prom: "🔷",
    rozetka: "🟢",
    allo: "🟠",
    shopify: "🛍️",
    foxtrot: "🦊",
  };
  return icons[code] || "📦";
}

function getMarketplaceLabel(code: string) {
  const labels: Record<string, string> = {
    prom: "Prom.ua",
    rozetka: "Rozetka",
    allo: "Allo",
    shopify: "Shopify",
    foxtrot: "Foxtrot",
  };
  return labels[code] || code;
}

function getReadinessColor(status: MarketplaceReadiness["status"]) {
  switch (status) {
    case "ready":
      return "bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800";
    case "missing_fields":
      return "bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-800";
    case "invalid":
      return "bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400 border-red-200 dark:border-red-800";
    case "not_enabled":
      return "bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700";
  }
}

function getReadinessIcon(status: MarketplaceReadiness["status"]) {
  switch (status) {
    case "ready":
      return <CheckCircle size={12} className="text-emerald-600 dark:text-emerald-400" />;
    case "missing_fields":
      return <AlertCircle size={12} className="text-amber-600 dark:text-amber-400" />;
    case "invalid":
      return <AlertCircle size={12} className="text-red-600 dark:text-red-400" />;
    case "not_enabled":
      return <MinusCircle size={12} className="text-slate-400 dark:text-slate-500" />;
  }
}

function getReadinessLabel(status: MarketplaceReadiness["status"]) {
  switch (status) {
    case "ready":
      return "Готово";
    case "missing_fields":
      return "Немає полів";
    case "invalid":
      return "Помилка";
    case "not_enabled":
      return "Вимкнено";
  }
}

export function MarketplaceChip({
  marketplace,
  readiness,
  compact = false,
}: MarketplaceChipProps) {
  const colorClass = getReadinessColor(readiness.status);
  const Icon = getReadinessIcon(readiness.status);
  const label = getReadinessLabel(readiness.status);

  if (compact) {
    return (
      <span
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border ${colorClass}`}
        title={`${getMarketplaceLabel(marketplace)}: ${label}${
          readiness.missing_fields.length > 0
            ? ` (${readiness.missing_fields.join(", ")})`
            : ""
        }`}
      >
        <span role="img" aria-label="icon" className="text-[11px]">
          {getMarketplaceIcon(marketplace)}
        </span>
        {Icon}
        <span className="capitalize">{marketplace}</span>
      </span>
    );
  }

  return (
    <div
      className={`rounded-xl border p-3 transition-colors ${colorClass}`}
      title={`${getMarketplaceLabel(marketplace)}: ${label}${
        readiness.missing_fields.length > 0
          ? ` — ${readiness.missing_fields.join(", ")}`
          : ""
      }${readiness.invalid_fields.length > 0 ? ` — ${readiness.invalid_fields.join(", ")}` : ""}`}
    >
      <div className="flex items-center gap-2">
        <span role="img" aria-label="icon" className="text-xl">
          {getMarketplaceIcon(marketplace)}
        </span>
        <strong>{getMarketplaceLabel(marketplace)}</strong>
      </div>
      <div className="flex items-center gap-2 mt-2">
        <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium">
          {Icon}
          {label}
        </span>
        {readiness.missing_fields.length > 0 && (
          <span className="text-[10px] text-muted flex-1 truncate">
            Не вистачає: {readiness.missing_fields.join(", ")}
          </span>
        )}
        {readiness.invalid_fields.length > 0 && (
          <span className="text-[10px] text-red-600 dark:text-red-400 flex-1 truncate">
            Помилка: {readiness.invalid_fields.join(", ")}
          </span>
        )}
      </div>
    </div>
  );
}
