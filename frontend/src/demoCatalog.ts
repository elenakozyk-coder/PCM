import { emptyCard, type Card } from "./types";

function illustration(kind: number, color: string) {
  const shapes = [
    '<g fill="none" stroke="#213547" stroke-width="5"><circle cx="90" cy="139" r="39"/><circle cx="228" cy="139" r="39"/></g><path d="m90 139 45-74 51 74H90l29-51h92l17 51-34-92h-22" fill="none" stroke="COLOR" stroke-width="7" stroke-linejoin="round"/><path d="M126 64h29m49-21h23" stroke="#213547" stroke-width="6" stroke-linecap="round"/>',
    '<rect x="105" y="22" width="110" height="172" rx="21" fill="#24354a"/><rect x="110" y="27" width="100" height="162" rx="17" fill="COLOR"/><path d="M111 153 210 48v133q0 8-8 8h-83q-9 0-9-9" fill="#ffffff25"/><rect x="140" y="31" width="40" height="9" rx="5" fill="#142434"/><circle cx="124" cy="55" r="7" fill="#ffffff66"/><circle cx="144" cy="55" r="7" fill="#ffffff66"/><path d="M146 181h28" stroke="white" stroke-width="3" stroke-linecap="round"/>',
    '<path d="m117 43-54 32-25 60 41 18 20-40v83h122v-83l20 40 41-18-25-60-54-32-23 19h-40Z" fill="COLOR" stroke="#293b4433" stroke-width="3"/><path d="M140 43q20 35 40 0M160 68v127m-48-83v40h32v-40m33 0v40h32v-40" fill="none" stroke="#ffffff55" stroke-width="4"/>',
    '<path d="M88 136V98a72 72 0 0 1 144 0v38" fill="none" stroke="#344358" stroke-width="24"/><path d="M90 100a70 70 0 0 1 140 0" fill="none" stroke="COLOR" stroke-width="15"/><rect x="65" y="109" width="47" height="72" rx="20" fill="#233548"/><rect x="208" y="109" width="47" height="72" rx="20" fill="#233548"/><rect x="72" y="117" width="27" height="56" rx="12" fill="COLOR"/><rect x="221" y="117" width="27" height="56" rx="12" fill="COLOR"/>',
    '<path d="m105 123-12 68m122-68 12 68" stroke="#42505b" stroke-width="9" stroke-linecap="round"/><rect x="95" y="24" width="130" height="116" rx="35" fill="COLOR"/><rect x="80" y="117" width="160" height="40" rx="18" fill="COLOR"/><path d="M111 43v63m98-63v63" stroke="#ffffff25" stroke-width="4" stroke-linecap="round"/>',
    '<path d="M58 128c13-5 21-19 28-50l54 12 45 36 65 13q19 4 20 30H52c-5-20-5-33 6-41Z" fill="COLOR" stroke="#27374833" stroke-width="3"/><path d="M52 169h218v17H52z" fill="#f9fbfc" stroke="#a7b3bc" stroke-width="2"/><path d="m124 103 25-12m-11 25 25-12m-11 25 25-12" stroke="#eff4f6" stroke-width="5"/><path d="m67 145 23-15 12 25H58" fill="#263f5144"/>',
  ];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="220" viewBox="0 0 320 220"><defs><radialGradient id="bg"><stop stop-color="#f2f7fa"/><stop offset="1" stop-color="#d9e4eb"/></radialGradient></defs><rect width="320" height="220" fill="url(#bg)"/><ellipse cx="160" cy="199" rx="93" ry="8" fill="#162d3e12"/>${shapes[kind].replaceAll("COLOR", color)}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export const originLabels: Record<string, string> = {
  prom: "Prom.ua",
  rozetka: "Rozetka",
  shopify: "Shopify",
  manual: "Вручну",
  ai: "AI-генерація",
  supplier: "Постачальник",
  unknown: "Не визначено",
};
export const demoCatalog: Card[] = [
  {
    title: "Велосипед Urban Explorer 28″",
    category: "Велосипеди",
    price: "14900",
    origin: "prom",
    color: "#20a99c",
  },
  {
    title: "Смартфон Nova Pro 256 GB",
    category: "Телефони",
    price: "21999",
    origin: "rozetka",
    color: "#9da5dc",
  },
  {
    title: "Куртка Everyday Utility",
    category: "Одяг",
    price: "2490",
    origin: "shopify",
    color: "#687f6e",
  },
  {
    title: "Навушники Studio Wireless",
    category: "Електроніка",
    price: "3290",
    origin: "prom",
    color: "#d8bf92",
  },
  {
    title: "Крісло Form Lounge",
    category: "Меблі",
    price: "7890",
    origin: "manual",
    color: "#5f9b9b",
  },
  {
    title: "Кросівки Motion Everyday",
    category: "Одяг",
    price: "2890",
    origin: "shopify",
    color: "#b7c0ba",
  },
].map((item, index) => ({
  ...emptyCard(),
  ...item,
  id: `demo-${index}`,
  workspace_id: "demo-preview",
  sku: `PCM-00${index + 1}`,
  status: index % 3 ? "confirmed" : "draft",
  version: 1,
  description:
    "Демонстраційна картка: назва, фото, категорія та ціна зібрані в єдиному просторі.",
  image_urls: [illustration(index, item.color)],
}));
