import { describe, expect, it } from "vitest";
import {
  assetId,
  attributeRows,
  parseAttributes,
  plainToHtml,
  validateEditor,
} from "./productEditorUtils";
import { emptyCard } from "./types";
import { parseMagicAction } from "./editorApi";

describe("typed product documents", () => {
  it("round trips nested JSON, null, booleans and numbers", () => {
    const value = {
      number: 42,
      bool: false,
      nested: { sizes: ["S", "M"] },
      empty: null,
      text: "000001",
    };
    expect(parseAttributes(attributeRows(value))).toEqual(value);
  });
  it("rejects duplicate keys and invalid numbers before saving", () => {
    const rows = attributeRows({ size: 2 });
    expect(() =>
      parseAttributes([...rows, { ...rows[0], id: "second" }]),
    ).toThrow(/унікальні/);
    for (const value of ["NaN", "Infinity", "2abc", "1e999", "", "02"])
      expect(() => parseAttributes([{ ...rows[0], value }])).toThrow();
    expect(() =>
      parseAttributes([{ ...rows[0], type: "json", value: "{oops" }]),
    ).toThrow(/JSON/);
  });
  it("preserves data keys without mutating object prototypes", () => {
    const result = parseAttributes([
      { id: "one", key: "__proto__", type: "json", value: '{"safe": true}' },
    ]);
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(Object.hasOwn(result, "__proto__")).toBe(true);
  });
  it("escapes legacy plain descriptions before rich text editing", () => {
    expect(plainToHtml('<img onerror="bad()">\n\nSecond & line')).toBe(
      "<p>&lt;img onerror=&quot;bad()&quot;&gt;</p><p>Second &amp; line</p>",
    );
  });
  it("checks fields across tabs without relying on hidden required inputs", () => {
    const card = {
      ...emptyCard(),
      sku: "0001",
      title: "Product",
      price: "12.00",
    };
    expect(() => validateEditor(card)).not.toThrow();
    expect(() => validateEditor({ ...card, sku: " " })).toThrow(/артикул/);
    expect(() => validateEditor({ ...card, price: "-1" })).toThrow(/ціну/);
    expect(() => validateEditor({ ...card, height_cm: "abc" })).toThrow(
      /Габарити/,
    );
  });
  it("only selects private images from the current workspace for AI", () => {
    const wid = "a".repeat(32),
      id = "b".repeat(32);
    expect(assetId(`/api/v1/workspaces/${wid}/assets/${id}`, wid)).toBe(id);
    expect(
      assetId(`/api/v1/workspaces/${wid}/assets/${id}`, "c".repeat(32)),
    ).toBeNull();
    expect(assetId("https://external.example/item.jpg", wid)).toBeNull();
  });
  it("never accepts a terminal AI action without a structured product", () => {
    expect(() =>
      parseMagicAction({
        id: "one",
        request_key: "key",
        status: "succeeded",
        result: null,
      }),
    ).toThrow();
    expect(() =>
      parseMagicAction({ id: "one", request_key: "key", status: "unknown" }),
    ).toThrow();
    expect(
      parseMagicAction({ id: "one", request_key: "key", status: "processing" })
        .status,
    ).toBe("processing");
  });
});
