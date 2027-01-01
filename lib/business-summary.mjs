import { resolveCustomerPaidUsd, parseMoneyUsd } from "./order-balance.mjs";
import { woolixCreditUsd } from "./woolix-summary.mjs";
import { estimateFoodCreditsUsed } from "./order-woolix-meta.mjs";

function isCvsOrder(o) {
  return (
    o?.brand === "cvs" ||
    String(o?.brand_name || "").toLowerCase() === "cvs" ||
    String(o?.items_summary || "")
      .toLowerCase()
      .includes("cvs")
  );
}

/** Your wholesale / API cost for a confirmed order (USD). */
export function orderSupplyCostUsd(o) {
  if (!o || String(o.status || "").toLowerCase() !== "confirmed") return 0;
  if (isCvsOrder(o)) {
    const w = Number(o.woolix_cost_usd);
    if (Number.isFinite(w) && w > 0) return w;
    const api = parseMoneyUsd(o.api_subtotal);
    if (api > 0) return api;
    return 0;
  }
  const used = estimateFoodCreditsUsed(o);
  if (used != null && used > 0) {
    const usd = woolixCreditUsd(used);
    return usd != null ? usd : 0;
  }
  return 0;
}

export function summarizeBusinessFromOrders(orders) {
  const list = Array.isArray(orders) ? orders : [];
  const today = new Date().toISOString().slice(0, 10);
  let total_received_usd = 0;
  let total_spent_usd = 0;
  let received_today_usd = 0;
  let spent_today_usd = 0;

  for (const o of list) {
    if (String(o.status || "").toLowerCase() !== "confirmed") continue;
    const paid = resolveCustomerPaidUsd(o);
    const spent = orderSupplyCostUsd(o);
    if (Number.isFinite(paid) && paid > 0) total_received_usd += paid;
    if (spent > 0) total_spent_usd += spent;
    if (String(o.logged_at || "").startsWith(today)) {
      if (paid > 0) received_today_usd += paid;
      if (spent > 0) spent_today_usd += spent;
    }
  }

  const round = (n) => Math.round(n * 100) / 100;
  total_received_usd = round(total_received_usd);
  total_spent_usd = round(total_spent_usd);
  received_today_usd = round(received_today_usd);
  spent_today_usd = round(spent_today_usd);

  return {
    total_received_usd,
    total_spent_usd,
    margin_usd: round(total_received_usd - total_spent_usd),
    received_today_usd,
    spent_today_usd,
    margin_today_usd: round(received_today_usd - spent_today_usd),
  };
}