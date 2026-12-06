import { useMemo } from "react";
import zxcvbn from "zxcvbn";

const labels = ["Дуже слабкий", "Слабкий", "Середній", "Сильний", "Дуже сильний"] as const;
const colors = ["#ef4444", "#f97316", "#eab308", "#84cc16", "#22c55e"] as const;

export function PasswordStrength({ password }: { password: string }) {
  const score = useMemo(() => (password ? zxcvbn(password).score : 0), [password]);
  const filled = password ? score + 1 : 0;
  return (
    <div className="space-y-2">
      <div className="flex gap-1.5" role="progressbar" aria-label="Сила пароля" aria-valuenow={score} aria-valuemin={0} aria-valuemax={4}>
        {labels.map((label, i) => (
          <div
            key={label}
            className="flex-1 h-2 rounded"
            style={{ background: i < filled ? colors[i] : "transparent", border: i < filled ? "none" : "1px solid currentColor" }}
          />
        ))}
      </div>
      <p className="text-xs font-medium" style={{ color: colors[score] }}>
        {labels[score]}
      </p>
    </div>
  );
}
