import { resolveCustomerPaidUsd, parseMoneyUsd } from "./order-balance.mjs";
import { woolixCreditUsd } from "./woolix-summary.mjs";
import { cvsCreditsPerCoupon } from "./cvs-pricing.mjs";
import { estimateFoodCreditsUsed } from "./order-woolix-meta.mjs";

function isCvsOrder(o) {
  const sum = String(o?.items_summary || "").toLowerCase();
  const bn = String(o?.brand_name || "").toLowerCase();
  return (
    o?.brand === "cvs" ||
    o?.brand === "chevron" ||
    bn === "cvs" ||
    bn.includes("chevron") ||
    bn.includes("texaco") ||
    sum.includes("cvs") ||
    sum.includes("chevron") ||
    sum.includes("texaco")
  );
}

function cvsOrderQty(o) {
  const m = String(o?.items_summary || "").match(/×\s*(\d+)/i);
  if (m) return Math.max(1, Math.floor(Number(m[1]) || 1));
  return 1;
}

/** Your wholesale / API cost for a confirmed order (USD). */
export function orderSupplyCostUsd(o) {
  if (!o || String(o.status || "").toLowerCase() !== "confirmed") return 0;
  if (isCvsOrder(o)) {
    const used = Number(o.credits_used);
    if (Number.isFinite(used) && used > 0) {
      const usd = woolixCreditUsd(used);
      if (usd != null && usd > 0) return usd;
    }
    const est = cvsCreditsPerCoupon(o) * cvsOrderQty(o);
    const usd = woolixCreditUsd(est);
    if (usd != null && usd > 0) return usd;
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