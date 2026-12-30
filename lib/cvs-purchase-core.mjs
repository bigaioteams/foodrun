import { randomUUID } from "crypto";

/**
 * Shared Woolix CVS buy flow (no customer wallet). Caller logs the order.
 * @param {object} ctx
 * @param {(offer: number, qty: number, idem: string) => Promise<object>} ctx.placeCvsWoolixOrder
 * @param {() => Promise<{ok:boolean, data?:object, error?:string, status?:number}>} ctx.fetchCvsOffersUpstream
 * @param {(order: object) => number} ctx.woolixOfferCostUsd
 * @param {(order: object) => string} ctx.woolixCvsOrderId
 * @param {(order: object) => Array} ctx.extractCvsCoupons
 * @param {(id: string, opts: object) => Promise<{coupons:Array, woolixOrder?:object}>} ctx.waitForCvsCouponsFromWoolix
 * @param {(n: number) => number} ctx.roundPrice
 */
export async function purchaseCvsFromWoolix(ctx, offer, qty) {
  const offerNum = Number(offer);
  const qtyClamped = Math.max(1, Math.min(20, Math.floor(Number(qty) || 1)));
  if (!Number.isFinite(offerNum) || offerNum <= 0) {
    const err = new Error("Invalid coupon offer.");
    err.status = 400;
    throw err;
  }
  const woolix = await ctx.fetchCvsOffersUpstream();
  if (!woolix.ok) {
    const err = new Error(woolix.error || "Could not verify offer");
    err.status = woolix.status === 503 ? 503 : 502;
    throw err;
  }
  const row = (woolix.data.offers || []).find((o) => Number(o.offer) === offerNum);
  if (!row) {
    const err = new Error("That coupon is not available.");
    err.status = 404;
    throw err;
  }
  if (row.available === 0) {
    const err = new Error("Sold out.");
    err.status = 409;
    throw err;
  }
  const idem = randomUUID();
  let order = await ctx.placeCvsWoolixOrder(offerNum, qtyClamped, idem);
  const st = String(order.status || "delivered").toLowerCase();
  if (st === "failed") {
    throw new Error(order.error || order.message || "CVS purchase failed");
  }
  let woolixOrderId = ctx.woolixCvsOrderId(order) || idem;
  let coupons = ctx.extractCvsCoupons(order);
  if (!coupons.length && woolixOrderId) {
    const waited = await ctx.waitForCvsCouponsFromWoolix(woolixOrderId, { maxMs: 28_000, intervalMs: 2000 });
    coupons = waited.coupons;
    if (waited.woolixOrder) order = { ...order, ...waited.woolixOrder };
    woolixOrderId = ctx.woolixCvsOrderId(order) || woolixOrderId;
  }
  const unitCost =
    ctx.woolixOfferCostUsd(order) > 0 ? ctx.woolixOfferCostUsd(order) : ctx.woolixOfferCostUsd(row);
  const woolixCost = ctx.roundPrice(unitCost * qtyClamped);
  return {
    offer: offerNum,
    qty: qtyClamped,
    row,
    order,
    woolixOrderId,
    coupons,
    st,
    woolixCost,
    creditsUsed: order.credit_used ?? order.credits_used ?? order.credits ?? null,
    creditsRemaining: order.credit_remaining ?? order.credits_remaining ?? null,
  };
}

export function cvsPurchaseCtx(serverDeps) {
  return {
    placeCvsWoolixOrder: serverDeps.placeCvsWoolixOrder,
    fetchCvsOffersUpstream: serverDeps.fetchCvsOffersUpstream,
    woolixOfferCostUsd: serverDeps.woolixOfferCostUsd,
    woolixCvsOrderId: serverDeps.woolixCvsOrderId,
    extractCvsCoupons: serverDeps.extractCvsCoupons,
    waitForCvsCouponsFromWoolix: serverDeps.waitForCvsCouponsFromWoolix,
    roundPrice: serverDeps.roundPrice,
  };
}