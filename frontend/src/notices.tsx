import type { ReactNode } from "react";
import toast from "react-hot-toast";
import { CircleAlert, Info, ShieldAlert, TriangleAlert } from "lucide-react";
import { ApiError } from "./api";
import {
  renewalMessage,
  severityClasses,
  severityLabels,
  type Severity,
} from "./errorLevels";

export function Notice({
  severity,
  children,
  className = "",
}: {
  severity: Severity;
  children: ReactNode;
  className?: string;
}) {
  const Icon = {
    info: Info,
    warning: TriangleAlert,
    critical: CircleAlert,
    security: ShieldAlert,
  }[severity];
  return (
    <div
      role={severity === "info" ? "status" : "alert"}
      data-severity={severity}
      className={`rounded-xl border p-3 text-sm flex gap-3 items-start ${severityClasses[severity]} ${className}`}
    >
      <Icon size={18} className="shrink-0 mt-0.5" />
      <div className="min-w-0">
        <span className="font-semibold block text-xs mb-1">
          {severityLabels[severity]}
        </span>
        <div>{children}</div>
      </div>
    </div>
  );
}
export function notify(
  message: string,
  severity: Severity = "info",
  options: { id?: string } = {},
) {
  return toast.custom(
    <Notice severity={severity} className="max-w-sm shadow-lg">
      {message}
    </Notice>,
    { duration: severity === "critical" ? 7000 : 4500, ...options },
  );
}
export function showError(cause: unknown, options: { id?: string } = {}) {
  const severity = cause instanceof ApiError ? cause.severity : "warning";
  const message =
    cause instanceof Error ? cause.message : "Не вдалося завершити дію";
  return notify(
    renewalMessage(
      message,
      cause instanceof ApiError ? cause.metadata.renew_at : null,
    ),
    severity,
    options,
  );
}
