import { formatUAH } from "./formatters";

export interface ProductMetrics {
  profit: number | null;
  marginPercent: number | null;
  markupPercent: number | null;
  isLoss: boolean;
  formattedProfit: string;
  formattedMargin: string;
  formattedMarkup: string;
}

export function calculateProductMetrics(
  price: number,
  costPrice: number | null | undefined,
): ProductMetrics {
  const validPrice = Number.isFinite(price) && price > 0;
  const validCost = costPrice != null && Number.isFinite(costPrice) && costPrice >= 0;
  if (!validPrice || !validCost) {
    return {
      profit: null,
      marginPercent: null,
      markupPercent: null,
      isLoss: false,
      formattedProfit: "—",
      formattedMargin: "—",
      formattedMarkup: "—",
    };
  }
  const profit = Number((price - costPrice).toFixed(2));
  const percentage = (denominator: number) => {
    const value = (profit / denominator) * 100;
    return Number.isFinite(value) ? Number(value.toFixed(1)) : null;
  };
  const marginPercent = percentage(price);
  const markupPercent =
    costPrice > 0 ? percentage(costPrice) : null;
  return {
    profit,
    marginPercent,
    markupPercent,
    isLoss: profit < 0,
    formattedProfit: formatUAH(profit),
    formattedMargin: formatPercent(marginPercent),
    formattedMarkup: formatPercent(markupPercent),
  };
}

export function formatPercent(value: number | null): string {
  return value == null ? "—" : `${value.toLocaleString("uk-UA", { maximumFractionDigits: 1 })}%`;
}

export const formatUah = formatUAH;
