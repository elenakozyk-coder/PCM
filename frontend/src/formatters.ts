export function formatUAH(amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount)) return "—";
  return `${new Intl.NumberFormat("uk-UA", {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount)} ₴`;
}

export function pluralizeUk(count: number, forms: [string, string, string]): string {
  const abs = Math.abs(count) % 100;
  if (abs >= 11 && abs <= 14) return forms[2];
  const last = abs % 10;
  return last === 1 ? forms[0] : last >= 2 && last <= 4 ? forms[1] : forms[2];
}
