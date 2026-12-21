import { emptyCard, type CardInput, type MarketplaceId } from "./types";

export function demoProducts(origin: string): CardInput[] {
  const examples = [
    { sku: "DEMO-SC-001", title: "Навушники Soundcore Pro ANC", brand: "Soundcore", category: "Електроніка", image: "earbuds", price: "3499", cost: "2150", stock: 24, channel: "rozetka", note: "Бездротові навушники з активним шумозаглушенням і зарядним футляром.", extra: { Колір: "Графітовий", "Інтерфейс підключення": "Bluetooth" } },
    { sku: "DEMO-BU-002", title: "Повербанк Baseus 20000 мА·год 65 Вт", brand: "Baseus", category: "Електроніка", image: "powerbank", price: "2399", cost: "1600", stock: 38, channel: "prom", note: "Портативний акумулятор для заряджання телефона та ноутбука через USB-C.", extra: { "Ємність акумулятора": "20 000 мА·год", Потужність: "65 Вт" } },
    { sku: "DEMO-PH-003", title: "Крапельна кавоварка Philips Daily", brand: "Philips", category: "Дім та сад", image: "coffee", price: "2199", cost: "1450", stock: 8, channel: "monomarket", note: "Крапельна кавоварка зі скляним глечиком і підігрівом для щоденного використання.", extra: { Матеріал: "Скло і пластик", Обʼєм: "1,2 л" } },
    { sku: "DEMO-MR-004", title: "Міський рюкзак Mark Ryden", brand: "Mark Ryden", category: "Одяг та взуття", image: "backpack", price: "1799", cost: "1030", stock: 17, channel: "", note: "Міський рюкзак з м’якою спинкою та окремим відділенням для ноутбука.", extra: { Колір: "Зелений", "Склад тканини": "Поліестер" } },
    { sku: "DEMO-MI-005", title: "Настільна світлодіодна лампа Xiaomi Mi Smart", brand: "Xiaomi", category: "Дім та сад", image: "lamp", price: "1999", cost: "1120", stock: 0, channel: "prom", note: "Настільна лампа з регулюванням яскравості та температури світла.", extra: { Матеріал: "Метал і пластик", Колір: "Білий" } },
  ];
  return examples.map((item) => ({
    ...emptyCard(), sku: item.sku, title: item.title, description: item.note,
    category: item.category, price: item.price, cost_price: item.cost, stock: item.stock,
    attributes: { Бренд: item.brand, ...Object.fromEntries(Object.entries(item.extra).filter(([, value]) => value !== undefined)) },
    marketplaces: item.channel ? { [item.channel as MarketplaceId]: true } : {},
    image_urls: [`${origin}/static/pcm-demo.svg#${item.image}`],
  }));
}
