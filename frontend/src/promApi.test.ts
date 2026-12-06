import { describe, expect, it } from "vitest";
import { parsePromResult } from "./promApi";

const item = {
  card_id: "card-1",
  sku: "0001",
  status: "success",
  message: "Оновлено",
  prom_product_id: "123",
  http_status: null,
  retry_after: null,
};
describe("Prom sync receipts", () => {
  it("accepts a complete per-SKU receipt", () => {
    const data = { run_id: "run-1", status: "success", items: [item] };
    expect(parsePromResult(data, ["card-1"])).toEqual(data);
  });
  it("accepts an incomplete running receipt for recovery", () => {
    expect(
      parsePromResult({ run_id: "run-1", status: "running", items: [] }, [
        "card-1",
      ]).status,
    ).toBe("running");
  });
  it.each([
    null,
    { run_id: "run-1", status: "success", items: [] },
    {
      run_id: "run-1",
      status: "success",
      items: [{ ...item, card_id: "other-workspace-card" }],
    },
    { run_id: "run-1", status: "success", items: [item, item] },
    {
      run_id: "run-1",
      status: "success",
      items: [{ ...item, status: "error" }],
    },
    { run_id: "run-1", status: "success", items: [{ ...item, message: null }] },
  ])("rejects a missing, contradictory or foreign receipt", (data) => {
    expect(() => parsePromResult(data, ["card-1"])).toThrow();
  });
});
