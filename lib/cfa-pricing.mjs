import { roundPrice } from "./cvs-pricing.mjs";
import { woolixCreditUsdRate } from "./woolix-summary.mjs";

export function cfaRewardKey(detail) {
  if (!detail || typeof detail !== "object") return "";
  return String(detail.formatted || detail.reward || "").trim();
}

export function defaultCfaConfig() {
  return { markupPercent: 400, prices: {} };
}

export function mergeCfaConfig(raw) {
  const d = defaultCfaConfig();
  const x = raw && typeof raw === "object" ? raw : {};
  const prices = { ...d.prices };
  if (x?.prices && typeof x.prices === "object") {
    for (const [k, v] of Object.entries(x.prices)) {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) prices[String(k)] = roundPrice(n);
    }
  }
  const markup = Number(x?.markupPercent);
  return {
    markupPercent: Number.isFinite(markup) && markup >= 0 ? markup : d.markupPercent,
    prices,
  };
}

export function normalizeCfaPurchasePatch(patch) {
  if (!patch || typeof patch !== "object") return null;
  const cfa = mergeCfaConfig(patch);
  if (cfa.markupPercent > 500) throw new Error("Chick-fil-A markup must be 500% or less.");
  return cfa;
}

export function cfaWholesaleUsd(detail, creditUsd) {
  const credits = Number(detail?.credits);
  const rate = Number(creditUsd);
  const r = Number.isFinite(rate) && rate > 0 ? rate : woolixCreditUsdRate();
  if (Number.isFinite(credits) && credits > 0) return roundPrice(credits * r);
  const retail = Number(detail?.retail_price);
  if (Number.isFinite(retail) && retail > 0) return roundPrice(retail * 0.8 * r);
  return 0;
}

export function customerPriceForCfaReward(detail, cfaCfg, creditUsd) {
  const key = cfaRewardKey(detail);
  if (key) {
    const fixed = cfaCfg?.prices?.[key];
    if (fixed != null && Number.isFinite(Number(fixed))) return roundPrice(Number(fixed));
  }
  const base = cfaWholesaleUsd(detail, creditUsd);
  if (!Number.isFinite(base) || base <= 0) return 0;
  const markup = Number(cfaCfg?.markupPercent) || 0;
  return roundPrice(base * (1 + markup / 100));
}

export function mapCfaRewardsForStore(woolixBody, cfaCfg, creditUsd) {
  const details = Array.isArray(woolixBody?.details) ? woolixBody.details : [];
  return details.map((d) => {
    const key = cfaRewardKey(d);
    const price = customerPriceForCfaReward(d, cfaCfg, creditUsd);
    const wholesale = cfaWholesaleUsd(d, creditUsd);
    return {
      ...d,
      offer: key,
      reward_name: key || String(d.reward || ""),
      label: String(d.reward || key || "Chick-fil-A reward"),
      price,
      price_usd: price,
      wholesale_usd: wholesale,
      daypart: d.daypart || "any",
      expires_on: d.expires_on || null,
      credits: Number(d.credits) || null,
      retail_price: d.retail_price ?? null,
      sold_out: false,
      available: 1,
      max_qty: 1,
    };
  });
}

/** Normalize Woolix CFA receipt into deliverable copy for the rewards UI. */
export function cfaDeliverableFromReceipt(receipt, meta = {}) {
  const r = receipt && typeof receipt === "object" ? receipt : {};
  const reward =
    meta.reward_name ||
    (Array.isArray(r.items) && r.items[0]) ||
    meta.label ||
    "Chick-fil-A reward";
  return {
    offer: "cfa",
    reward: String(reward),
    phone: r.phone || "",
    email: r.email || "",
    password: r.password || "",
    customer_name: r.customer_name || "",
    loyalty_id: r.loyalty_id || "",
    store: r.vendor_name || meta.store_name || "",
    occasion: r.occasion || "",
    expiration: meta.expires_on || meta.expiration || "",
    qr_code: r.qr_code || "",
    job_id: meta.job_id || "",
  };
}