import { roundPrice, woolixOfferCostUsd, woolixCvsWholesaleUsd } from "./cvs-pricing.mjs";
import { woolixCreditUsdRate } from "./woolix-summary.mjs";

export const CHEVRON_OFFER_CODE = "chevron";

export function defaultChevronConfig() {
  return { markupPercent: 0, prices: { [CHEVRON_OFFER_CODE]: 3.5 } };
}

export function mergeChevronConfig(raw) {
  const d = defaultChevronConfig();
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
    markupPercent: Number.isFinite(markup) && markup >= 0 ? markup : 0,
    prices,
  };
}

export function normalizeChevronPurchasePatch(patch) {
  if (!patch || typeof patch !== "object") return null;
  const chevron = mergeChevronConfig(patch);
  if (chevron.markupPercent > 500) throw new Error("Chevron markup must be 500% or less.");
  return chevron;
}

export function customerPriceForChevronOffer(woolixOffer, chevronCfg) {
  const o = woolixOffer || {};
  const key = String(o.offer ?? CHEVRON_OFFER_CODE);
  const fixed = chevronCfg?.prices?.[key] ?? chevronCfg?.prices?.[CHEVRON_OFFER_CODE];
  if (fixed != null && Number.isFinite(Number(fixed))) return roundPrice(fixed);
  const base = woolixOfferCostUsd(o, woolixCreditUsdRate());
  if (!Number.isFinite(base) || base <= 0) return 0;
  const markup = Number(chevronCfg?.markupPercent) || 0;
  return roundPrice(base * (1 + markup / 100));
}

export function chevronWholesaleUsd(offerRow, qty = 1) {
  return woolixCvsWholesaleUsd(offerRow, { qty, creditUsd: woolixCreditUsdRate() });
}