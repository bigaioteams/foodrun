import { parseMoneyUsd } from "./order-balance.mjs";

/** Extract Woolix credit usage from an order status payload. */
export function woolixCreditsFromBody(body) {
  if (!body || typeof body !== "object") return null;
  for (const key of ["credit_used", "credits_used", "credits"]) {
    const n = Number(body[key]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/** Rough credit estimate from logged API/menu subtotal when Woolix didn't persist credits (display only). */
export function estimateFoodCreditsUsed(order) {
  const direct = Number(order?.credits_used);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const api = parseMoneyUsd(order?.api_subtotal || order?.subtotal);
  if (api <= 0) return null;
  const brand = String(order?.brand || order?.brand_slug || "").toLowerCase();
  if (brand === "fg" || brand === "fiveguys" || brand === "7now" || brand === "sevennow") return 4;
  return Math.max(2, Math.round(api * 0.8));
}

export function enrichOrderWoolixFields(order, woolixBody) {
  if (!order || typeof order !== "object") return order;
  const body = woolixBody && typeof woolixBody === "object" ? woolixBody : {};
  const r = body.receipt && typeof body.receipt === "object" ? body.receipt : {};
  const credits = woolixCreditsFromBody(body) ?? order.credits_used;
  const apiSub = r.subtotal ?? body.subtotal ?? order.api_subtotal ?? order.subtotal;
  return {
    ...order,
    credits_used: credits ?? order.credits_used,
    credits_remaining: body.credit_remaining ?? body.credits_remaining ?? order.credits_remaining,
    api_subtotal: apiSub != null && apiSub !== "" ? String(apiSub) : order.api_subtotal,
    subtotal: order.subtotal || (apiSub != null ? String(apiSub) : ""),
  };
}