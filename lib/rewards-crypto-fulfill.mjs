import { randomUUID } from "crypto";
import { cfaDeliverableFromReceipt, cfaRewardKey, customerPriceForCfaReward } from "./cfa-pricing.mjs";
import { purchaseCvsFromWoolix } from "./cvs-purchase-core.mjs";

export { cfaRewardKey };

/** @param {object} woolixData @param {string} rewardName */
export function findCfaRewardDetail(woolixData, rewardName) {
  const want = String(rewardName || "").trim();
  const details = Array.isArray(woolixData?.details) ? woolixData.details : [];
  return details.find(
    (d) =>
      cfaRewardKey(d) === want ||
      String(d.formatted || "").trim() === want ||
      String(d.reward || "").trim() === want,
  );
}

/**
 * @param {object} payload rewards_payload from pending checkout
 * @param {object} deps
 */
export async function fulfillRewardsCryptoPurchase(payload, deps) {
  const kind = String(payload?.kind || "").toLowerCase();
  if (kind === "cfa") return fulfillCfaRewardsPurchase(payload, deps);
  if (kind === "chevron") return fulfillChevronRewardsPurchase(payload, deps);
  if (kind === "cvs") return fulfillCvsRewardsPurchase(payload, deps);
  const err = new Error("Unknown rewards checkout type.");
  err.status = 400;
  throw err;
}

async function fulfillCvsRewardsPurchase(payload, deps) {
  const offer = Number(payload.offer);
  const qty = Math.max(1, Math.min(20, Math.floor(Number(payload.qty) || 1)));
  const bought = await purchaseCvsFromWoolix(deps.getCvsPurchaseCtx(), offer, qty);
  return logRewardsCryptoResult({
    kind: "cvs",
    bought,
    deps,
    brand: "cvs",
    brand_name: "CVS",
    store_name: "Coupons",
    items_summary: bought.order?.label || `CVS $${bought.offer} off × ${bought.qty}`,
    cvs_label: bought.order?.label || `CVS $${bought.offer} off`,
  });
}

async function fulfillChevronRewardsPurchase(payload, deps) {
  const offer = String(payload.offer || "chevron").toLowerCase();
  const qty = Math.max(1, Math.min(20, Math.floor(Number(payload.qty) || 1)));
  const bought = await purchaseCvsFromWoolix(deps.getChevronPurchaseCtx(), offer, qty);
  return logRewardsCryptoResult({
    kind: "chevron",
    bought,
    deps,
    brand: "chevron",
    brand_name: "Chevron & Texaco",
    store_name: "Rewards",
    items_summary: bought.order?.label || `Chevron & Texaco Rewards × ${bought.qty}`,
    cvs_label: bought.order?.label || "Chevron & Texaco Rewards",
  });
}

async function fulfillCfaRewardsPurchase(payload, deps) {
  const location_number = String(payload.location_number || "").trim();
  if (!location_number) throw new Error("Restaurant location missing.");
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (!items.length && payload.reward_name) {
    items.push({ reward_name: payload.reward_name });
  }
  if (!items.length) throw new Error("No menu items in cart.");
  const fulfillment_method = Number(payload.fulfillment_method) === 2 ? 2 : 1;
  const first_name = String(payload.first_name || "").trim().slice(0, 40);
  const last_name = String(payload.last_name || "").trim().slice(0, 40);
  if (!first_name || !last_name) {
    const err = new Error("Enter pickup first and last name.");
    err.status = 400;
    throw err;
  }
  const selections =
    payload.selections && typeof payload.selections === "object" && !Array.isArray(payload.selections)
      ? payload.selections
      : {};

  const cat = await deps.fetchCfaCatalogUpstream();
  if (!cat.ok) throw new Error(cat.error || "Could not verify menu.");

  const deliverables = [];
  const jobIds = [];
  let lastReceipt = null;
  let creditsUsed = 0;
  let woolixCost = 0;

  for (const line of items.slice(0, 8)) {
    const reward_name = String(line.reward_name || "").trim();
    const detail = findCfaRewardDetail(cat.data, reward_name);
    if (!detail) throw new Error(`Menu item no longer available: ${reward_name}`);
    const placed = await deps.placeCfaWoolixOrder(
      {
        location_number,
        reward_name: cfaRewardKey(detail) || reward_name,
        selections: line.selections || selections,
        fulfillment_method,
        first_name,
        last_name,
        submit: true,
      },
      randomUUID(),
    );
    const jobId = String(placed.job_id || placed.id || "").trim();
    if (!jobId) throw new Error("Order did not return a job id");
    const { woolixOrder, receipt } = await deps.waitForCfaWoolixOrder(jobId, {
      maxMs: 120_000,
      intervalMs: 2500,
    });
    const st = String(woolixOrder?.status || placed.status || "").toLowerCase();
    if (st === "failed") throw new Error(woolixOrder?.error || "Chick-fil-A order failed");
    if (!receipt || typeof receipt !== "object") {
      throw new Error("One of your orders is still processing — check Track order shortly.");
    }
    jobIds.push(jobId);
    lastReceipt = receipt;
    creditsUsed += Number(receipt.credit_used) || 0;
    woolixCost += deps.cfaWholesaleUsd(detail, deps.creditUsd);
    deliverables.push(
      cfaDeliverableFromReceipt(receipt, {
        job_id: jobId,
        reward_name: cfaRewardKey(detail) || reward_name,
        expires_on: detail.expires_on,
        store_name: receipt.vendor_name,
      }),
    );
  }

  const primary = jobIds[0];
  const labels = deliverables.map((d) => d.reward).filter(Boolean);
  const storeLabel = lastReceipt?.vendor_name || location_number;
  const items_summary =
    deliverables.length === 1
      ? `${labels[0]} @ ${storeLabel}`
      : `${deliverables.length} items @ ${storeLabel}`;

  const orderRow = {
    id: randomUUID(),
    logged_at: new Date().toISOString(),
    job_id: primary,
    job_ids: jobIds,
    status: "confirmed",
    brand: "cfa",
    brand_name: "Chick-fil-A",
    store_name: storeLabel,
    items_summary,
    cvs_label: labels.join(", ") || "Chick-fil-A Rewards",
    cfa_reward_name: deliverables[0]?.reward,
    payment_method: "crypto",
    woolix_cost_usd: woolixCost > 0 ? woolixCost : null,
    credits_used: creditsUsed || null,
    cvs_coupons: deliverables,
    cfa_receipt: lastReceipt,
    user_id: deps.userId || "",
    user_email: deps.userEmail || "",
  };

  return {
    job_id: primary,
    job_ids: jobIds,
    coupons: deliverables,
    rewards_order: orderRow,
    status: "confirmed",
  };
}

function logRewardsCryptoResult({ kind, bought, deps, brand, brand_name, store_name, items_summary, cvs_label }) {
  const { order, woolixOrderId, coupons, st, woolixCost, creditsUsed, creditsRemaining } = bought;
  const orderRow = {
    id: randomUUID(),
    logged_at: new Date().toISOString(),
    job_id: woolixOrderId,
    woolix_cvs_order_id: woolixOrderId,
    status: st === "partial" ? "queued" : "confirmed",
    brand,
    brand_name,
    store_name,
    items_summary,
    cvs_label,
    payment_method: "crypto",
    woolix_cost_usd: woolixCost > 0 ? woolixCost : null,
    credits_used: creditsUsed,
    credits_remaining: creditsRemaining,
    user_id: deps.userId || "",
    user_email: deps.userEmail || "",
    cvs_coupons: coupons,
  };
  return {
    job_id: woolixOrderId,
    coupons,
    rewards_order: orderRow,
    status: order.status,
  };
}

export async function quoteRewardsCheckout(payload, deps) {
  const kind = String(payload?.kind || "").toLowerCase();
  if (kind === "cfa") {
    const cat = await deps.fetchCfaCatalogUpstream();
    if (!cat.ok) {
      const err = new Error(cat.error || "Could not load menu");
      err.status = 502;
      throw err;
    }
    const items = Array.isArray(payload.items) ? payload.items : [];
    if (!items.length && payload.reward_name) items.push({ reward_name: payload.reward_name });
    if (!items.length) {
      const err = new Error("Cart is empty.");
      err.status = 400;
      throw err;
    }
    const cfaCfg = deps.mergeCfaConfig(deps.readStoreConfig().cfa);
    let total = 0;
    const lines = [];
    for (const line of items.slice(0, 8)) {
      const reward_name = String(line.reward_name || "").trim();
      const detail = findCfaRewardDetail(cat.data, reward_name);
      if (!detail) {
        const err = new Error(`Invalid item: ${reward_name}`);
        err.status = 404;
        throw err;
      }
      const unit = customerPriceForCfaReward(detail, cfaCfg, deps.creditUsd);
      if (unit <= 0) {
        const err = new Error("Item not available for purchase.");
        err.status = 400;
        throw err;
      }
      total += unit;
      lines.push({
        reward_name: cfaRewardKey(detail) || reward_name,
        label: detail.reward || reward_name,
        unit_price: unit,
        expires_on: detail.expires_on,
      });
    }
    return { ok: true, kind, total: deps.roundPrice(total), lines, item_count: lines.length };
  }
  if (kind === "chevron") {
    const chevronCfg = deps.mergeChevronConfig(deps.readStoreConfig().chevron);
    const woolix = await deps.fetchChevronOffersUpstream();
    if (!woolix.ok) throw new Error(woolix.error || "Could not verify offer");
    const row = (woolix.data.offers || []).find((o) => String(o.offer) === "chevron");
    if (!row || row.available === 0) throw new Error("Sold out.");
    const qty = Math.max(1, Math.min(20, Math.floor(Number(payload.qty) || 1)));
    const unit = deps.customerPriceForChevronOffer(row, chevronCfg);
    return { ok: true, kind, total: deps.roundPrice(unit * qty), unit_price: unit, qty };
  }
  if (kind === "cvs") {
    const offer = Number(payload.offer);
    const qty = Math.max(1, Math.min(20, Math.floor(Number(payload.qty) || 1)));
    const woolix = await deps.fetchCvsOffersUpstream();
    if (!woolix.ok) throw new Error(woolix.error || "Could not verify offer");
    const row = (woolix.data.offers || []).find((o) => Number(o.offer) === offer);
    if (!row) throw new Error("Coupon not available.");
    const cvsCfg = deps.mergeCvsConfig(deps.readStoreConfig().cvs);
    const unit = deps.customerPriceForOffer(row, cvsCfg, deps.cvsListCreditUsd(woolix.data, row));
    return { ok: true, kind, total: deps.roundPrice(unit * qty), unit_price: unit, qty };
  }
  const err = new Error("Unknown rewards type.");
  err.status = 400;
  throw err;
}