import { randomUUID } from "crypto";
import { cvsCreditsPerCoupon, isCvsOfferSoldOut } from "./cvs-pricing.mjs";

function woolixCreditsBalance(woolixData) {
  const rem = woolixData?.credits_remaining ?? woolixData?.credit_remaining;
  const n = Number(rem);
  return Number.isFinite(n) ? n : null;
}

function isWoolixCvsStockError(message) {
  const m = String(message || "").toLowerCase();
  return (
    (m.includes("stock") && (m.includes("unavailable") || m.includes("not available"))) ||
    m.includes("try again shortly")
  );
}

function clarifyCvsStockError(message, woolixData, row, qty) {
  if (!isWoolixCvsStockError(message)) return message;
  const bal = woolixCreditsBalance(woolixData);
  const need = cvsCreditsPerCoupon(row) * qty;
  if (bal != null && bal < need) {
    return `Not enough Woolix API credits for this buy (need ~${need}, balance ${bal}). Add credits on Woolix, then use Admin → Refresh on Woolix credits.`;
  }
  const avail = Number(row?.available);
  if (Number.isFinite(avail) && avail > 0) {
    return `Woolix reported a temporary stock glitch for this coupon (${avail} still listed). Wait a few seconds and try again — no need to refresh the whole page.`;
  }
  return message;
}

function assertCvsOfferPurchasable(row, qty) {
  if (isCvsOfferSoldOut(row)) {
    const err = new Error("Sold out.");
    err.status = 409;
    throw err;
  }
  const avail = Number(row?.available);
  if (Number.isFinite(avail) && avail > 0 && qty > avail) {
    const err = new Error(`Only ${avail} available for this coupon — lower quantity and try again.`);
    err.status = 409;
    throw err;
  }
}

function assertWoolixCreditsForPurchase(woolixData, row, qty) {
  const bal = woolixCreditsBalance(woolixData);
  if (bal == null) return;
  const need = cvsCreditsPerCoupon(row) * qty;
  if (bal < need) {
    const err = new Error(
      `Not enough Woolix API credits (need ~${need}, you have ${bal}). Add credits on Woolix, then refresh credits in admin.`,
    );
    err.status = 402;
    throw err;
  }
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function placeCvsWoolixOrderWithRetry(ctx, offer, qty, woolixData) {
  const attempt = async (retryLabel) => {
    assertWoolixCreditsForPurchase(woolixData, ctx.findOfferRow(woolixData, offer), qty);
    const idem = randomUUID();
    let order;
    try {
      order = await ctx.placeWoolixOrder(offer, qty, idem);
    } catch (e) {
      const row = ctx.findOfferRow(woolixData, offer);
      const msg = clarifyCvsStockError(e.message, woolixData, row, qty);
      const err = new Error(msg);
      err.status = e.status;
      err.code = e.code;
      err.woolixStock = isWoolixCvsStockError(e.message);
      throw err;
    }
    const st = String(order.status || "delivered").toLowerCase();
    if (st === "failed") {
      const row = ctx.findOfferRow(woolixData, offer);
      const raw = order.error || order.message || "Rewards purchase failed";
      const msg = clarifyCvsStockError(raw, woolixData, row, qty);
      const err = new Error(msg);
      err.woolixStock = isWoolixCvsStockError(raw);
      throw err;
    }
    return order;
  };

  try {
    return await attempt(false);
  } catch (e) {
    if (!e.woolixStock) throw e;
    await sleepMs(2_000);
    const fresh = await ctx.fetchOffersUpstream();
    if (!fresh.ok) throw e;
    const row = ctx.findOfferRow(fresh.data, offer);
    if (!row || isCvsOfferSoldOut(row)) throw e;
    assertCvsOfferPurchasable(row, qty);
    woolixData = fresh.data;
    try {
      return await attempt(true);
    } catch (retryErr) {
      const row2 = ctx.findOfferRow(woolixData, offer);
      const msg = clarifyCvsStockError(retryErr.message, woolixData, row2, qty);
      const err = new Error(msg);
      err.status = retryErr.status;
      err.code = retryErr.code;
      throw err;
    }
  }
}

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
  assertCvsOfferPurchasable(row, qtyClamped);
  assertWoolixCreditsForPurchase(woolix.data, row, qtyClamped);
  let order = await placeCvsWoolixOrderWithRetry(ctx, offer, qtyClamped, woolix.data);
  const st = String(order.status || "delivered").toLowerCase();
  let woolixOrderId = ctx.woolixOrderId(order) || "";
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