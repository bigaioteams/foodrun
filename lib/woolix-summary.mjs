const CREDIT_USD = Number(process.env.WOOLIX_CREDIT_USD) || 0.25;

export function woolixCreditUsd(credits) {
  const n = Number(credits);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * CREDIT_USD * 100) / 100;
}

export function summarizeWoolixFromOrders(orders) {
  const list = Array.isArray(orders) ? orders : [];
  let lastRemaining = null;
  let lastRemainingAt = null;
  let totalCreditsUsed = 0;
  let creditsToday = 0;
  const today = new Date().toISOString().slice(0, 10);

  for (const o of list) {
    const used = Number(o.credits_used);
    if (o.status === "confirmed" && Number.isFinite(used) && used > 0) {
      totalCreditsUsed += used;
      if (String(o.logged_at || "").startsWith(today)) creditsToday += used;
    }
    const rem = o.credits_remaining;
    if (rem != null && rem !== "" && o.logged_at) {
      if (!lastRemainingAt || o.logged_at > lastRemainingAt) {
        lastRemaining = rem;
        lastRemainingAt = o.logged_at;
      }
    }
  }

  return {
    credit_usd_rate: CREDIT_USD,
    credits_remaining: lastRemaining,
    credits_remaining_as_of: lastRemainingAt,
    credits_remaining_note:
      lastRemaining != null
        ? "From your most recent order poll (Woolix does not expose a standalone balance API)."
        : "Place an order to refresh — Woolix returns credit_remaining on each job.",
    total_credits_used: totalCreditsUsed,
    credits_used_today: creditsToday,
    total_woolix_usd: woolixCreditUsd(totalCreditsUsed),
    today_woolix_usd: woolixCreditUsd(creditsToday),
  };
}

export function woolixCostForOrder(o) {
  const used = Number(o?.credits_used);
  if (!Number.isFinite(used) || used <= 0) return null;
  return woolixCreditUsd(used);
}