export type Severity = "info" | "warning" | "critical" | "security";
export const severityLabels: Record<Severity, string> = {
  info: "Інформація",
  warning: "Попередження",
  critical: "Критична помилка",
  security: "Блокування безпеки",
};
export const severityClasses: Record<Severity, string> = {
  info: "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200",
  warning:
    "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100",
  critical:
    "border-red-300 bg-red-50 text-red-950 dark:border-red-800 dark:bg-red-950 dark:text-red-100",
  security: "border-black bg-black text-white dark:border-slate-600",
};
export function httpSeverity(status: number): Severity {
  return status === 423 ? "security" : status >= 500 ? "critical" : "warning";
}
export function eventSeverity(status: string, destination: string): Severity {
  if (status === "security_locked") return "security";
  if (
    status === "error" &&
    ["prom", "prom_api", "google_sheets"].includes(destination)
  )
    return "critical";
  return ["error", "missing", "unknown", "interrupted"].includes(status)
    ? "warning"
    : "info";
}
export function renewalMessage(message: string, renewAt?: string | null) {
  if (!renewAt || Number.isNaN(Date.parse(renewAt))) return message;
  return `${message} Оновлення: ${new Date(renewAt).toLocaleDateString("uk-UA")}.`;
}
