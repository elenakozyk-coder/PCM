import { json, request, workspacePath } from "./api";

type ValidationIssue = {
  severity: "error" | "warning";
  message: string;
};

type ExportValidationReport = {
  valid: boolean;
  channels: { issues: ValidationIssue[] }[];
  items: {
    sku: string;
    checks: { issues: ValidationIssue[] }[];
  }[];
};

export type ExportValidationDestination =
  | "xlsx"
  | "csv"
  | "google_sheets"
  | "prom"
  | "prom_import"
  | "prom_xlsx";

export async function validateExport(
  workspaceId: string,
  cardIds: string[],
  destinations: ExportValidationDestination[],
) {
  return request<ExportValidationReport>(
    workspacePath(workspaceId, "/exports/validate"),
    json("POST", { card_ids: cardIds, destinations }),
  );
}

export function exportValidationErrors(report: ExportValidationReport) {
  const channelErrors = report.channels.flatMap((channel) =>
    channel.issues
      .filter((issue) => issue.severity === "error")
      .map((issue) => issue.message),
  );
  const itemErrors = report.items.flatMap((item) =>
    item.checks.flatMap((check) =>
      check.issues
        .filter((issue) => issue.severity === "error")
        .map((issue) => `${item.sku}: ${issue.message}`),
    ),
  );
  return [...new Set([...channelErrors, ...itemErrors])];
}
