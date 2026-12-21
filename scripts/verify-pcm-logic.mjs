import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build } from "../frontend/node_modules/esbuild/lib/main.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const compiled = await build({
  absWorkingDir: root,
  stdin: {
    contents: [
      'export * from "./frontend/src/financeUtils";',
      'export * from "./frontend/src/ymlFeedGenerator";',
      'export * from "./frontend/src/usePermissions";',
      'export * from "./frontend/src/validateProductForMarketplaces";',
      'export * from "./frontend/src/formatters";',
    ].join("\n"),
    resolveDir: root,
  },
  bundle: true, platform: "node", format: "esm", write: false,
});
const logic = await import("data:text/javascript;base64," + Buffer.from(compiled.outputFiles[0].text).toString("base64"));

const { calculateProductMetrics, escapeXml, generateMarketplaceYmlFeed, usePermissions, validateProductForMarketplaces } = logic;
assert.equal(calculateProductMetrics(0, 500).marginPercent, null);
const { profit, marginPercent, markupPercent, isLoss } = calculateProductMetrics(750, 500);
assert.deepEqual({ profit, marginPercent, markupPercent, isLoss }, { profit: 250, marginPercent: 33.3, markupPercent: 50, isLoss: false });
assert.equal(calculateProductMetrics(100, 120).isLoss, true);
assert.equal(calculateProductMetrics(999, 0).markupPercent, null);
assert.equal(calculateProductMetrics(Infinity, 0).marginPercent, null);
assert.equal(logic.pluralizeUk(113, ["товар", "товари", "товарів"]), "товарів");

assert.equal(escapeXml('Test & "Quote" <Tag>'), "Test &amp; &quot;Quote&quot; &lt;Tag&gt;");
const product = {
  id: "1", sku: "A&1", title: 'Кабель USB-C & Lightning "Pro" <2м>',
  description: "Захисна оболонка & гнучкий кабель ]]> для заряджання.",
  price: 750, stock: 11, status: "active", category: "Кабелі & адаптери", brand: "PCM",
  images: [
    { url: "data:image/png;base64,abc", order: 0, isMain: true },
    { url: "https://example.org/photo?a=1&b=2", order: 1, isMain: false },
  ],
  attributes: [{ name: 'Матеріал "X"', value: "ПВХ & нейлон" }],
  marketplaces: {},
};
const feed = generateMarketplaceYmlFeed([product, { ...product, status: "draft" }], { generatedAt: new Date("2026-12-12T09:00:00Z") });
assert.equal(feed.exported, 1);
assert.equal(feed.skipped, 1);
const parser = spawnSync(process.env.PCM_PYTHON || (process.platform === "win32" ? "python" : "python3"),
  ["-c", [
    "import sys, xml.etree.ElementTree as xml",
    "root = xml.fromstring(sys.stdin.buffer.read())",
    "assert root.tag == 'yml_catalog'",
    "offers = root.findall('./shop/offers/offer')",
    "assert len(offers) == 1 and offers[0].attrib['id'] == 'A&1'",
    "offer = offers[0]",
    "assert ']]>' in offer.findtext('description') and ' & ' in offer.findtext('name')",
    "assert offer.findtext('picture') == 'https://example.org/photo?a=1&b=2'",
    "assert offer.findtext('stock_quantity') == '11'",
    "assert offer.findtext('param') == 'ПВХ & нейлон'",
  ].join("\n")],
  { input: feed.xml, encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" } },
);
assert.equal(parser.status, 0, parser.error?.message || parser.stderr || "XML parse failed");
assert.deepEqual(validateProductForMarketplaces(product), []);
assert.deepEqual(new Set(validateProductForMarketplaces({ title: "", brand: "", attributes: [], price: 0, description: "", images: [] })
  .map(({ code }) => code)), new Set(["INVALID_TITLE", "INVALID_PRICE", "MISSING_IMAGE", "MISSING_BRAND", "MISSING_DESCRIPTION"]));

for (const role of ["owner", "admin", "manager", "content_editor", "packer", "viewer"]) {
  const permissions = usePermissions({ role });
  assert.equal(permissions.canDeleteProduct, role === "owner" || role === "admin", role);
  assert.equal(permissions.canManageTeam, role === "owner" || role === "admin", role);
  assert.equal(permissions.canDeleteWorkspace, role === "owner", role);
}
assert.equal(usePermissions({ role: "viewer", permissions: ["products:*"] }).canCreateProduct, false);
assert.equal(usePermissions({ role: "packer" }).canEditPricingAndCost, false);
assert.equal(usePermissions({ role: "packer" }).canEditStockOnly, true);
console.log("PCM: фінансові розрахунки, XML, валідація і матриця шести ролей пройшли перевірку.");
