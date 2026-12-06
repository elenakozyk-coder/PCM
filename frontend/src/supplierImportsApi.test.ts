import { describe, expect, it } from "vitest";
import {
  mappingSignature,
  parseImportJob,
  validateSupplierFile,
} from "./supplierImportsApi";

const job = {
  id: "import-1",
  filename: "supplier.csv",
  supplier_name: "Supplier",
  can_manage: true,
  status: "ready",
  total: 2,
  done: 0,
  created: 0,
  updated: 0,
  skipped: 0,
  errors: 0,
  revision: 1,
  sku_remaining: 100,
  summary: { create: 2, update: 0, skip: 0, error: 0 },
  columns: [{ key: "c0", label: "SKU", sample: "A" }],
  fields: [{ key: "sku", label: "SKU" }],
  mapping: { sku: "c0" },
  mode: "create_only",
};
describe("supplier import confirmations", () => {
  it("accepts a validated plan and stable progress receipt", () => {
    expect(parseImportJob(job)).toEqual(job);
    expect(
      parseImportJob({ ...job, status: "processing", done: 1, created: 1 })
        .done,
    ).toBe(1);
  });
  it.each([
    null,
    {},
    { ...job, status: "unknown" },
    { ...job, done: 1 },
    { ...job, created: 3, done: 3 },
    { ...job, summary: {} },
    { ...job, mapping: { sku: "c100" } },
  ])("rejects malformed or contradictory receipts", (input) => {
    expect(() => parseImportJob(input)).toThrow();
  });
  it("requires a new review for actual mapping or mode changes", () => {
    expect(
      mappingSignature({ sku: "c0", title: "c1" }, "create_only", "UAH"),
    ).toBe(mappingSignature({ title: "c1", sku: "c0" }, "create_only", "UAH"));
    expect(mappingSignature({ sku: "c0" }, "upsert", "UAH")).not.toBe(
      mappingSignature({ sku: "c0" }, "create_only", "UAH"),
    );
  });
  it("rejects empty, oversized and unsupported files before upload", () => {
    expect(validateSupplierFile(new File(["x"], "supplier.csv"))).toBeNull();
    expect(validateSupplierFile(new File([], "supplier.csv"))).toContain(
      "непорожній",
    );
    expect(validateSupplierFile(new File(["x"], "supplier.xls"))).toContain(
      "XLSX",
    );
    const oversized = { name: "supplier.xlsx", size: 11 * 1024 * 1024 } as File;
    expect(validateSupplierFile(oversized)).toContain("10 МБ");
  });
});
