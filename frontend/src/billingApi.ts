import { json, request, workspacePath } from "./api";

export type Offer = {
  sku: string;
  label: string;
  unit_amount: number | null;
  currency: string;
  interval: "month" | null;
  details?: string;
};
export type Order = {
  id: string;
  sku: string;
  quantity: number;
  status: string;
  amount_minor: number;
  currency: string;
  checkout_url: string | null;
  created_at: string;
  expires_at: string;
  message?: string;
};
export type Contract = {
  id: string;
  sku: string;
  quantity: number;
  status: string;
  cancel_at_period_end: boolean;
  paid_until: string | null;
};
export type Payments = {
  enabled: boolean;
  ready: boolean;
  test_mode: boolean;
  recurring_enabled: boolean;
  paid_access: boolean;
  catalogue: Offer[];
  orders: Order[];
  contracts: Contract[];
};
export const money = (minor: number, currency: string = "uah") =>
  new Intl.NumberFormat("uk-UA", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(minor / 100);
export const getPayments = (workspace: string) =>
  request<Payments>(workspacePath(workspace, "/billing"));
export const refreshOrder = (workspace: string, id: string) =>
  request<Order>(
    workspacePath(
      workspace,
      `/billing/orders/${encodeURIComponent(id)}/refresh`,
    ),
    json("POST"),
  );

export function checkoutKey(
  workspace: string,
  sku: string,
  quantity: number,
): string {
  const key = `pcm-checkout:${workspace}:${sku}:${quantity}`;
  let value = sessionStorage.getItem(key);
  if (!value) {
    value = crypto.randomUUID();
    sessionStorage.setItem(key, value);
  }
  return value;
}
export function forgetCheckout(
  workspace: string,
  sku: string,
  quantity: number,
) {
  sessionStorage.removeItem(`pcm-checkout:${workspace}:${sku}:${quantity}`);
}
export const createCheckout = (
  workspace: string,
  offer: Offer,
  quantity: number,
) =>
  request<Order>(
    workspacePath(workspace, "/billing/checkout"),
    json("POST", {
      sku: offer.sku,
      quantity,
      request_key: checkoutKey(workspace, offer.sku, quantity),
    }),
  );

export function checkoutUrl(value: string): string {
  const parsed = new URL(value);
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== "pay.mbnk.biz" ||
    parsed.username ||
    parsed.password
  )
    throw new Error("Некоректне посилання оплати");
  return parsed.href;
}
