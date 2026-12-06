import { describe, expect, it } from "vitest";
import { checkoutUrl, money } from "./billingApi";

describe("checkout destination", () => {
  it("accepts only the hosted Monobank HTTPS origin", () => {
    expect(checkoutUrl("https://pay.mbnk.biz/c/pay/cs_test")).toBe(
      "https://pay.mbnk.biz/c/pay/cs_test",
    );
    for (const url of [
      "javascript:alert(1)",
      "http://pay.mbnk.biz/pay",
      "https://pay.mbnk.biz.attacker.example/pay",
      "https://attacker@pay.mbnk.biz/pay",
      "https://example.com/pay",
    ])
      expect(() => checkoutUrl(url)).toThrow();
  });
  it("formats integer cents as EUR without losing the decimal part", () => {
    expect(money(1999, "eur")).toContain("19,99");
    expect(money(1900, "eur")).toContain("19,00");
  });
});
