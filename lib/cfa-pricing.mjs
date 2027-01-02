import { roundPrice } from "./cvs-pricing.mjs";
import { woolixCreditUsdRate } from "./woolix-summary.mjs";

export function cfaRewardKey(detail) {
  if (!detail || typeof detail !== "object") return "";
  return String(detail.formatted || detail.reward || "").trim();
}

export function defaultCfaConfig() {
  /** Markup on menu retail (not Woolix credit cost). 0 = charge menu retail exactly. */
  return { markupPercent: 0, prices: {} };
}

/**
 * Woolix `retail_price` on the CFA catalog is often low (e.g. 3.2 for nuggets).
 * Use known menu prices by reward title, then listed retail, then credits heuristic.
 */
export function cfaMenuRetailUsd(detail) {
  const name = String(detail?.reward || "").trim();
  const lower = name.toLowerCase();
  if (/^5 ct chick-fil-a.*nuggets/.test(lower) && !/\sor\s/.test(lower)) return 4.15;
  if (/\sor\s.*grilled nuggets/i.test(name) || /grilled nuggets/i.test(lower)) return 4.65;
  const listed = Number(detail?.retail_price);
  if (Number.isFinite(listed) && listed >= 4) return roundPrice(listed);
  const credits = Number(detail?.credits);
  if (Number.isFinite(credits) && credits > 0) {
    return roundPrice(Math.max(2, credits) / 0.8);
  }
  if (Number.isFinite(listed) && listed > 0) return roundPrice(listed);
  return 0;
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
  const menu = cfaMenuRetailUsd(detail);
  const markup = Number(cfaCfg?.markupPercent) || 0;
  if (menu > 0) return roundPrice(menu * (1 + markup / 100));
  const base = cfaWholesaleUsd(detail, creditUsd);
  if (!Number.isFinite(base) || base <= 0) return 0;
  return roundPrice(base * (1 + markup / 100));
}

export function mapCfaRewardsForStore(woolixBody, cfaCfg, creditUsd) {
  const details = Array.isArray(woolixBody?.details) ? woolixBody.details : [];
  return details.map((d) => {
    const key = cfaRewardKey(d);
    const menuRetail = cfaMenuRetailUsd(d);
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
      menu_retail: menuRetail > 0 ? menuRetail : null,
      retail_price: menuRetail > 0 ? menuRetail : d.retail_price ?? null,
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