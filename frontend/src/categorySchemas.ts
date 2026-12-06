import type { JSONSchema7 } from "json-schema";

export type MarketplaceMap = Record<
  string,
  {
    required_fields: string[];
    field_mapping: Record<string, string>;
    category_id?: string;
  }
>;

export type CategorySchemaConfig = {
  category: string;
  version: number;
  schema: JSONSchema7;
  marketplaceMap: MarketplaceMap;
  icon: string;
  color: string;
};

export const CATEGORY_SCHEMAS: Record<string, CategorySchemaConfig> = {
  "Футболки": {
    category: "Футболки",
    version: 1,
    icon: "👕",
    color: "emerald",
    schema: {
      type: "object",
      title: "Футболки",
      required: ["title", "category", "sku", "attributes.color", "attributes.size"],
      properties: {
        title: { type: "string", maxLength: 60 },
        description: { type: "string", maxLength: 4000 },
        category: { type: "string", const: "Футболки" },
        sku: { type: "string", maxLength: 100 },
        barcode: { type: "string", maxLength: 100 },
        price: { type: "number", minimum: 0 },
        currency: { type: "string", pattern: "^[A-Z]{3}$" },
        attributes: {
          type: "object",
          properties: {
            color: {
              type: "string",
              enum: ["червоний", "синій", "чорний", "білий", "сірий", "зелений", "жовтий", "помаранчевий", "фіолетовий", "рожевий"],
            },
            size: {
              type: "string",
              enum: ["XS", "S", "M", "L", "XL", "XXL", "3XL", "4XL"],
            },
            material: { type: "string" },
            gender: { type: "string", enum: ["чоловіча", "жіноча", "унісекс", "дитяча"] },
            sleeve_length: { type: "string", enum: ["короткий", "довгий", "без рукавів"] },
            neckline: { type: "string", enum: ["коло", "v-край", "поло", "капюшон"] },
            pattern: { type: "string", enum: ["однобарвний", "під шкарпетку", "під клітку", "з друком", "з вишивкою"] },
          },
          required: ["color", "size"],
        },
        dimensions: {
          type: "object",
          properties: {
            height_cm: { type: "number" },
            width_cm: { type: "number" },
            length_cm: { type: "number" },
            weight_kg: { type: "number" },
          },
        },
        seo_tags: { type: "array", items: { type: "string" }, maxItems: 20 },
      },
    },
    marketplaceMap: {
      prom: {
        required_fields: [
          "title",
          "description",
          "price",
          "currency",
          "attributes.color",
          "attributes.size",
          "attributes.material",
          "attributes.gender",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
          currency: "currency",
        },
        category_id: "12345",
      },
      rozetka: {
        required_fields: [
          "title",
          "description",
          "price",
          "attributes.color",
          "attributes.size",
          "attributes.material",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "67890",
      },
      foxtrot: {
        required_fields: ["title", "description", "price", "attributes.color", "attributes.size"],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "11111",
      },
      shopify: {
        required_fields: ["title", "description", "price", "attributes.color", "attributes.size"],
        field_mapping: {
          title: "title",
          description: "body_html",
          price: "price",
        },
        category_id: "22222",
      },
      allo: {
        required_fields: ["title", "description", "price", "attributes.color", "attributes.size"],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "33333",
      },
    },
  },
  "Смартфони": {
    category: "Смартфони",
    version: 1,
    icon: "📱",
    color: "blue",
    schema: {
      type: "object",
      title: "Смартфони",
      required: [
        "title",
        "category",
        "sku",
        "attributes.brand",
        "attributes.model",
        "attributes.storage",
        "attributes.color",
      ],
      properties: {
        title: { type: "string", maxLength: 60 },
        description: { type: "string", maxLength: 4000 },
        category: { type: "string", const: "Смартфони" },
        sku: { type: "string", maxLength: 100 },
        barcode: { type: "string", maxLength: 100 },
        price: { type: "number", minimum: 0 },
        currency: { type: "string", pattern: "^[A-Z]{3}$" },
        attributes: {
          type: "object",
          properties: {
            brand: { type: "string" },
            model: { type: "string" },
            storage: {
              type: "string",
              enum: ["64GB", "128GB", "256GB", "512GB", "1TB"],
            },
            color: { type: "string" },
            screen_size: { type: "string", pattern: "^\\d+(\\.\\d+)?\\s*inch$" },
            battery_mah: { type: "integer", minimum: 1000 },
            os: { type: "string", enum: ["iOS", "Android"] },
            ram_gb: { type: "integer", minimum: 2 },
            processor: { type: "string" },
            camera_mp: { type: "string" },
            sim_type: { type: "string", enum: ["nano", "esim", "dual"] },
            warranty_months: { type: "integer", minimum: 6 },
          },
          required: ["brand", "model", "storage", "color"],
        },
        dimensions: {
          type: "object",
          properties: {
            height_cm: { type: "number" },
            width_cm: { type: "number" },
            length_cm: { type: "number" },
            weight_kg: { type: "number" },
          },
        },
        seo_tags: { type: "array", items: { type: "string" }, maxItems: 20 },
      },
    },
    marketplaceMap: {
      prom: {
        required_fields: [
          "title",
          "description",
          "price",
          "currency",
          "attributes.brand",
          "attributes.model",
          "attributes.storage",
          "attributes.color",
          "attributes.screen_size",
          "attributes.battery_mah",
          "attributes.os",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
          currency: "currency",
        },
        category_id: "1001",
      },
      rozetka: {
        required_fields: [
          "title",
          "description",
          "price",
          "attributes.brand",
          "attributes.model",
          "attributes.storage",
          "attributes.color",
          "attributes.screen_size",
          "attributes.os",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "1002",
      },
      foxtrot: {
        required_fields: [
          "title",
          "description",
          "price",
          "attributes.brand",
          "attributes.model",
          "attributes.storage",
          "attributes.color",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "1003",
      },
      shopify: {
        required_fields: [
          "title",
          "description",
          "price",
          "attributes.brand",
          "attributes.model",
          "attributes.storage",
          "attributes.color",
        ],
        field_mapping: {
          title: "title",
          description: "body_html",
          price: "price",
        },
        category_id: "1004",
      },
      allo: {
        required_fields: [
          "title",
          "description",
          "price",
          "attributes.brand",
          "attributes.model",
          "attributes.storage",
          "attributes.color",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "1005",
      },
    },
  },
  "Косметика": {
    category: "Косметика",
    version: 1,
    icon: "💄",
    color: "pink",
    schema: {
      type: "object",
      title: "Косметика",
      required: ["title", "category", "sku", "attributes.brand", "attributes.volume_ml"],
      properties: {
        title: { type: "string", maxLength: 60 },
        description: { type: "string", maxLength: 4000 },
        category: { type: "string", const: "Косметика" },
        sku: { type: "string", maxLength: 100 },
        barcode: { type: "string", maxLength: 100 },
        price: { type: "number", minimum: 0 },
        currency: { type: "string", pattern: "^[A-Z]{3}$" },
        attributes: {
          type: "object",
          properties: {
            brand: { type: "string" },
            volume_ml: { type: "integer", minimum: 1 },
            type: {
              type: "string",
              enum: [
                "крем",
                "серум",
                "тон",
                "помада",
                "маска",
                "очищувач",
                "тонік",
                "парфум",
                "дезодорант",
                "шампунь",
              ],
            },
            skin_type: {
              type: "string",
              enum: ["нормальна", "суха", "жирна", "комбінована", "чутлива", "будь-яка"],
            },
            ingredients: { type: "string" },
            expiry_date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
            spf: { type: "integer", minimum: 0, maximum: 100 },
            organic: { type: "boolean" },
            cruelty_free: { type: "boolean" },
          },
          required: ["brand", "volume_ml"],
        },
        dimensions: {
          type: "object",
          properties: {
            height_cm: { type: "number" },
            width_cm: { type: "number" },
            length_cm: { type: "number" },
            weight_kg: { type: "number" },
          },
        },
        seo_tags: { type: "array", items: { type: "string" }, maxItems: 20 },
      },
    },
    marketplaceMap: {
      prom: {
        required_fields: [
          "title",
          "description",
          "price",
          "currency",
          "attributes.brand",
          "attributes.volume_ml",
          "attributes.type",
          "attributes.ingredients",
          "attributes.expiry_date",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
          currency: "currency",
        },
        category_id: "2001",
      },
      rozetka: {
        required_fields: [
          "title",
          "description",
          "price",
          "attributes.brand",
          "attributes.volume_ml",
          "attributes.type",
          "attributes.ingredients",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "2002",
      },
      foxtrot: {
        required_fields: ["title", "description", "price", "attributes.brand", "attributes.volume_ml"],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "2003",
      },
      shopify: {
        required_fields: ["title", "description", "price", "attributes.brand", "attributes.volume_ml"],
        field_mapping: {
          title: "title",
          description: "body_html",
          price: "price",
        },
        category_id: "2004",
      },
      allo: {
        required_fields: ["title", "description", "price", "attributes.brand", "attributes.volume_ml"],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "2005",
      },
    },
  },
  "Меблі": {
    category: "Меблі",
    version: 1,
    icon: "🪑",
    color: "amber",
    schema: {
      type: "object",
      title: "Меблі",
      required: ["title", "category", "sku", "attributes.material", "dimensions"],
      properties: {
        title: { type: "string", maxLength: 60 },
        description: { type: "string", maxLength: 4000 },
        category: { type: "string", const: "Меблі" },
        sku: { type: "string", maxLength: 100 },
        barcode: { type: "string", maxLength: 100 },
        price: { type: "number", minimum: 0 },
        currency: { type: "string", pattern: "^[A-Z]{3}$" },
        attributes: {
          type: "object",
          properties: {
            material: { type: "string" },
            color: { type: "string" },
            furniture_type: {
              type: "string",
              enum: [
                "стілець",
                "стіл",
                "диван",
                "ліжко",
                "шафа",
                "комод",
                "полиця",
                "тумба",
                "крісло",
                "пуф",
              ],
            },
            assembly_required: { type: "boolean" },
            warranty_months: { type: "integer", minimum: 6 },
            max_load_kg: { type: "number" },
            style: {
              type: "string",
              enum: ["модерн", "класичний", "скандинавський", "лофт", "мінімалізм", "прівенс"],
            },
          },
          required: ["material"],
        },
        dimensions: {
          type: "object",
          properties: {
            height_cm: { type: "number" },
            width_cm: { type: "number" },
            length_cm: { type: "number" },
            weight_kg: { type: "number" },
          },
          required: ["height_cm", "width_cm", "length_cm"],
        },
        seo_tags: { type: "array", items: { type: "string" }, maxItems: 20 },
      },
    },
    marketplaceMap: {
      prom: {
        required_fields: [
          "title",
          "description",
          "price",
          "currency",
          "attributes.material",
          "attributes.furniture_type",
          "dimensions.height_cm",
          "dimensions.width_cm",
          "dimensions.length_cm",
          "attributes.color",
          "attributes.assembly_required",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
          currency: "currency",
        },
        category_id: "3001",
      },
      rozetka: {
        required_fields: [
          "title",
          "description",
          "price",
          "attributes.material",
          "attributes.furniture_type",
          "dimensions.height_cm",
          "dimensions.width_cm",
          "dimensions.length_cm",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "3002",
      },
      foxtrot: {
        required_fields: [
          "title",
          "description",
          "price",
          "attributes.material",
          "dimensions.height_cm",
          "dimensions.width_cm",
          "dimensions.length_cm",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "3003",
      },
      shopify: {
        required_fields: [
          "title",
          "description",
          "price",
          "attributes.material",
          "attributes.furniture_type",
        ],
        field_mapping: {
          title: "title",
          description: "body_html",
          price: "price",
        },
        category_id: "3004",
      },
      allo: {
        required_fields: [
          "title",
          "description",
          "price",
          "attributes.material",
          "attributes.furniture_type",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "3005",
      },
    },
  },
  "Товари для дому": {
    category: "Товари для дому",
    version: 1,
    icon: "🏠",
    color: "teal",
    schema: {
      type: "object",
      title: "Товари для дому",
      required: ["title", "category", "sku"],
      properties: {
        title: { type: "string", maxLength: 60 },
        description: { type: "string", maxLength: 4000 },
        category: { type: "string", const: "Товари для дому" },
        sku: { type: "string", maxLength: 100 },
        barcode: { type: "string", maxLength: 100 },
        price: { type: "number", minimum: 0 },
        currency: { type: "string", pattern: "^[A-Z]{3}$" },
        attributes: {
          type: "object",
          properties: {
            material: { type: "string" },
            color: { type: "string" },
            purpose: {
              type: "string",
              enum: [
                "прибирання",
                "організація",
                "декор",
                "текстиль",
                "кухня",
                "ванна",
                "інструменти",
                "безпека",
              ],
            },
            dimensions_cm: { type: "string" },
            weight_kg: { type: "number" },
            package_quantity: { type: "integer", minimum: 1 },
            eco_friendly: { type: "boolean" },
          },
          required: [],
        },
        dimensions: {
          type: "object",
          properties: {
            height_cm: { type: "number" },
            width_cm: { type: "number" },
            length_cm: { type: "number" },
            weight_kg: { type: "number" },
          },
        },
        seo_tags: { type: "array", items: { type: "string" }, maxItems: 20 },
      },
    },
    marketplaceMap: {
      prom: {
        required_fields: [
          "title",
          "description",
          "price",
          "currency",
          "attributes.material",
          "attributes.purpose",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
          currency: "currency",
        },
        category_id: "4001",
      },
      rozetka: {
        required_fields: [
          "title",
          "description",
          "price",
          "attributes.material",
          "attributes.purpose",
        ],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "4002",
      },
      foxtrot: {
        required_fields: ["title", "description", "price", "attributes.material"],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "4003",
      },
      shopify: {
        required_fields: ["title", "description", "price"],
        field_mapping: {
          title: "title",
          description: "body_html",
          price: "price",
        },
        category_id: "4004",
      },
      allo: {
        required_fields: ["title", "description", "price", "attributes.material"],
        field_mapping: {
          title: "name",
          description: "description",
          price: "price",
        },
        category_id: "4005",
      },
    },
  },
};

export function getCategorySchema(category: string): CategorySchemaConfig | undefined {
  return CATEGORY_SCHEMAS[category];
}

export function getCategoryAttributes(config?: CategorySchemaConfig | null) {
  const attributes = config?.schema.properties?.attributes;
  return typeof attributes === "object" ? attributes.properties ?? {} : {};
}

export function getAllCategories(): string[] {
  return Object.keys(CATEGORY_SCHEMAS);
}

export function getMarketplaceReadiness(
  category: string,
  marketplace: string,
  payload: Record<string, any>
): {
  status: "ready" | "missing_fields" | "invalid" | "not_enabled";
  missing_fields: string[];
  invalid_fields: string[];
} {
  const schema = CATEGORY_SCHEMAS[category];
  if (!schema) {
    return { status: "not_enabled", missing_fields: [], invalid_fields: [] };
  }

  const mpConfig = schema.marketplaceMap[marketplace];
  if (!mpConfig) {
    return { status: "not_enabled", missing_fields: [], invalid_fields: [] };
  }

  const requiredFields = mpConfig.required_fields;
  const missing_fields: string[] = [];
  const invalid_fields: string[] = [];

  for (const field of requiredFields) {
    const value = getNestedValue(payload, field);
    if (value === undefined || value === null || value === "") {
      missing_fields.push(field);
    }
  }

  if (missing_fields.length > 0) {
    return { status: "missing_fields", missing_fields, invalid_fields: [] };
  }

  return { status: "ready", missing_fields: [], invalid_fields: [] };
}

function getNestedValue(obj: Record<string, any>, path: string): any {
  const keys = path.split(".");
  let current: any = obj;
  for (const key of keys) {
    if (current && typeof current === "object" && key in current) {
      current = current[key];
    } else {
      return undefined;
    }
  }
  return current;
}
