import type { Product, ValidationIssue } from "./types";

export function validateProductForMarketplaces(
  product: Pick<Product, "images" | "title" | "price" | "description" | "brand" | "attributes">,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  // Missing photo → images tab
  if (
    !product.images ||
    product.images.length === 0 ||
    product.images.every((img) => !img.url)
  ) {
    issues.push({
      code: "MISSING_IMAGE",
      marketplace: "general",
      message: "Додайте мінімум 1 фото товару",
      targetTab: "images",
      fieldSelector: '[data-field="images-upload"]',
    });
  }

  // Missing/short title → basic tab
  if (!product.title || product.title.trim().length < 5) {
    issues.push({
      code: "INVALID_TITLE",
      marketplace: "general",
      message: "Вкажіть назву товару (мінімум 5 символів)",
      targetTab: "basic",
      fieldSelector: '[data-field="title"]',
    });
  }

  // Invalid price (<= 0) → basic tab
  if (!Number.isFinite(product.price) || product.price <= 0) {
    issues.push({
      code: "INVALID_PRICE",
      marketplace: "general",
      message: "Вкажіть роздрібну ціну більшу за 0 ₴",
      targetTab: "basic",
      fieldSelector: '[data-field="price"]',
    });
  }

  // Missing brand → attributes tab
  const hasBrand = !!product.brand?.trim() || product.attributes.some(
    ({ name, value }) => ["бренд", "brand", "виробник", "vendor"].includes(name.toLocaleLowerCase("uk")) && value.trim().length > 0,
  );
  if (!hasBrand) {
    issues.push({
      code: "MISSING_BRAND",
      marketplace: "general",
      message: "Вкажіть бренд у характеристиках товару",
      targetTab: "attributes",
      fieldSelector: '[data-field="brand"]',
    });
  }

  // Missing description → basic tab
  if (product.description.replace(/<[^>]*>/g, " ").trim().length < 15) {
    issues.push({
      code: "MISSING_DESCRIPTION",
      marketplace: "general",
      message: "Додайте детальний опис товару",
      targetTab: "basic",
      fieldSelector: '[data-field="description"]',
    });
  }

  return issues;
}
