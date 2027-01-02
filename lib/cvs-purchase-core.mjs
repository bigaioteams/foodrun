import { randomUUID } from "crypto";

/**
 * Shared Woolix CVS buy flow (no customer wallet). Caller logs the order.
 * @param {object} ctx
 * @param {(offer: number, qty: number, idem: string) => Promise<object>} ctx.placeCvsWoolixOrder
 * @param {() => Promise<{ok:boolean, data?:object, error?:string, status?:number}>} ctx.fetchOffersUpstream
 * @param {(offer: *, qty: number, idem: string) => Promise<object>} ctx.placeWoolixOrder
 * @param {(data: object, offerRef: *) => object|undefined} ctx.findOfferRow
 * @param {(offerRef: *) => void} [ctx.validateOfferRef]
 * @param {(order: object, row: object, qty: number) => { creditsUsed: number, woolixCost: number }} ctx.cvsSupplyCost
 * @param {(order: object) => string} ctx.woolixOrderId
 * @param {(order: object) => Array} ctx.extractCoupons
 * @param {(id: string, opts: object) => Promise<{coupons:Array, woolixOrder?:object}>} ctx.waitForCouponsFromWoolix
 * @param {(n: number) => number} ctx.roundPrice
 */
export async function purchaseCvsFromWoolix(ctx, offer, qty, opts = {}) {
  const qtyClamped = Math.max(1, Math.min(20, Math.floor(Number(qty) || 1)));
  if (ctx.validateOfferRef) {
    try {
      ctx.validateOfferRef(offer);
    } catch (e) {
      const err = new Error(e.message || "Invalid offer.");
      err.status = 400;
      throw err;
    }
  } else {
    const offerNum = Number(offer);
    if (!Number.isFinite(offerNum) || offerNum <= 0) {
      const err = new Error("Invalid coupon offer.");
      err.status = 400;
      throw err;
    }
  }
  const woolix = await ctx.fetchOffersUpstream();
  if (!woolix.ok) {
    const err = new Error(woolix.error || "Could not verify offer");
    err.status = woolix.status === 503 ? 503 : 502;
    throw err;
  }
  const row = ctx.findOfferRow(woolix.data, offer);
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
  let order = await ctx.placeWoolixOrder(offer, qtyClamped, idem);
  const st = String(order.status || "delivered").toLowerCase();
  if (st === "failed") {
    throw new Error(order.error || order.message || "Rewards purchase failed");
  }
  let woolixOrderId = ctx.woolixOrderId(order) || idem;
  let coupons = ctx.extractCoupons(order);
  const waitMs = Number(opts.waitForCouponsMs);
  const waitForCouponsMs = Number.isFinite(waitMs) && waitMs >= 0 ? waitMs : 28_000;
  if (!coupons.length && woolixOrderId && waitForCouponsMs > 0) {
    const waited = await ctx.waitForCouponsFromWoolix(woolixOrderId, {
      maxMs: waitForCouponsMs,
      intervalMs: 2000,
    });
    coupons = waited.coupons;
    if (waited.woolixOrder) order = { ...order, ...waited.woolixOrder };
    woolixOrderId = ctx.woolixOrderId(order) || woolixOrderId;
  }
  const supply = ctx.cvsSupplyCost(order, row, qtyClamped);
  const woolixCost = ctx.roundPrice(supply.woolixCost);
  const creditsUsed = supply.creditsUsed;
  return {
    offer,
    qty: qtyClamped,
    row,
    order,
    woolixOrderId,
    coupons,
    st,
    woolixCost,
    creditsUsed,
    creditsRemaining: order.credit_remaining ?? order.credits_remaining ?? null,
  };
}

export function cvsPurchaseCtx(serverDeps) {
  return {
    placeWoolixOrder: serverDeps.placeWoolixOrder,
    fetchOffersUpstream: serverDeps.fetchOffersUpstream,
    findOfferRow: serverDeps.findOfferRow,
    validateOfferRef: serverDeps.validateOfferRef,
    cvsSupplyCost: serverDeps.cvsSupplyCost,
    woolixOrderId: serverDeps.woolixOrderId,
    extractCoupons: serverDeps.extractCoupons,
    waitForCouponsFromWoolix: serverDeps.waitForCouponsFromWoolix,
    roundPrice: serverDeps.roundPrice,
  };
}