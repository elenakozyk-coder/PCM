import { ArrowRight } from "lucide-react";
import type { ValidationIssue } from "./types";

export function ValidationIssues({ issues, onSelect }: {
  issues: ValidationIssue[];
  onSelect: (issue: ValidationIssue) => void;
}) {
  if (!issues.length) return <p className="text-sm text-brand">Основні поля готові до перевірки маркетплейсом.</p>;
  return (
    <ul className="space-y-1 text-sm">
      {issues.map((issue) => <li key={issue.code}>
        <button type="button" className="flex items-center gap-2 text-left text-amber-800 underline dark:text-amber-200"
          onClick={() => onSelect(issue)}><ArrowRight className="shrink-0" size={13} /> {issue.message}</button>
      </li>)}
    </ul>
  );
}
