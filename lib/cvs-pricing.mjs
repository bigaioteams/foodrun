import { woolixCreditUsdRate } from "./woolix-summary.mjs";

export function roundPrice(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0;
  return Math.round(x * 100) / 100;
}

/** Credits charged for one CVS coupon (Woolix listing or order body). */
export function woolixCreditsFromObject(o) {
  if (!o || typeof o !== "object") return null;
  for (const key of [
    "credit_used",
    "credits_used",
    "credits",
    "credit_cost",
    "credits_per_coupon",
    "credits_per_unit",
  ]) {
    const n = Number(o[key]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

export function cvsCreditsPerCoupon(o) {
  const each = Number(o?.credits_each);
  if (Number.isFinite(each) && each > 0 && each <= 24) return each;
  const hint = woolixCreditsFromObject(o);
  if (hint != null && hint > 0 && hint <= 24) return hint;
  const env = Number(process.env.WOOLIX_CVS_CREDITS_PER_COUPON);
  if (Number.isFinite(env) && env > 0) return env;
  return 2;
}

/**
 * Your wholesale USD for CVS (credits × $/credit). Woolix "price" fields are often
 * coupon face value ($3 off), not what you pay — never use those for supply cost.
 */
export function woolixCvsWholesaleUsd(offerOrOrder, opts = {}) {
  const qty = Math.max(1, Math.floor(Number(opts.qty) || 1));
  const rate =
    Number(opts.creditUsd) > 0 ? Number(opts.creditUsd) : woolixCreditUsdRate();
  const o = offerOrOrder || {};
  let credits = woolixCreditsFromObject(o);
  const per = cvsCreditsPerCoupon(o);
  if (credits != null && credits > 0) {
    if (credits === per && qty > 1) credits = per * qty;
    return roundPrice(credits * rate);
  }
  return roundPrice(per * qty * rate);
}

export function defaultCvsConfig() {
  return { markupPercent: 400, prices: {} };
}

export function mergeCvsConfig(raw) {
  const d = defaultCvsConfig();
  const x = raw && typeof raw === "object" ? raw : {};
  const prices = {};
  if (x.prices && typeof x.prices === "object") {
    for (const [k, v] of Object.entries(x.prices)) {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) prices[String(k)] = roundPrice(n);
    }
  }
  const markupRaw = x.markupPercent;
  let markupPercent = d.markupPercent;
  if (markupRaw !== undefined && markupRaw !== null && markupRaw !== "") {
    const markup = Number(markupRaw);
    if (Number.isFinite(markup) && markup >= 0) markupPercent = markup;
  }
  if (markupPercent === 0 && Object.keys(prices).length === 0) {
    markupPercent = d.markupPercent;
  }
  return {
    markupPercent,
    prices,
  };
}

/**
 * Wholesale USD for one CVS coupon at list time — prefer Woolix `price_usd` on each offer,
 * then credits_each × credit rate, then legacy credit hints / env default.
 */
export function woolixOfferCostUsd(woolixOffer, creditUsd) {
  const o = woolixOffer || {};
  const listed = Number(o.price_usd);
  if (Number.isFinite(listed) && listed > 0) return roundPrice(listed);
  const each = Number(o.credits_each);
  if (Number.isFinite(each) && each > 0) {
    const rate =
      Number(creditUsd) > 0
        ? Number(creditUsd)
        : Number(o.credit_usd) > 0
          ? Number(o.credit_usd)
          : woolixCreditUsdRate();
    return roundPrice(each * rate);
  }
  return woolixCvsWholesaleUsd(o, { qty: 1, creditUsd });
}

/** Customer price from wholesale USD and store CVS config (markup or fixed override). */
export function retailPriceFromWholesaleUsd(wholesaleUsd, offerKey, cvsCfg) {
  const key = String(offerKey ?? "");
  const fixed = cvsCfg?.prices?.[key];
  if (fixed != null && Number.isFinite(Number(fixed))) return roundPrice(fixed);
  const base = Number(wholesaleUsd);
  if (!Number.isFinite(base) || base <= 0) return 0;
  const markup = Number(cvsCfg?.markupPercent) || 0;
  return roundPrice(base * (1 + markup / 100));
}

/** Customer USD price for one coupon. */
export function customerPriceForOffer(woolixOffer, cvsCfg, creditUsd) {
  const o = woolixOffer || {};
  const key = String(o.offer ?? "");
  const wholesale = woolixOfferCostUsd(o, creditUsd);
  return retailPriceFromWholesaleUsd(wholesale, key, cvsCfg);
}

export function normalizeCvsPurchasePatch(patch) {
  if (!patch || typeof patch !== "object") return null;
  const cvs = mergeCvsConfig(patch);
  if (cvs.markupPercent > 500) throw new Error("CVS markup must be 500% or less.");
  return cvs;
}

export function isCvsOfferSoldOut(o) {
  if (!o || typeof o !== "object") return true;
  if (o.sold_out === true) return true;
  const n = Number(o.available);
  if (Number.isFinite(n) && n <= 0) return true;
  return false;
}

function byFaceValue(a, b) {
  return (Number(a.offer) || 0) - (Number(b.offer) || 0);
}

/** In-stock first, then by coupon face value; sold out at the bottom. */
export function sortCvsOffersForDisplay(offers) {
  const list = Array.isArray(offers) ? [...offers] : [];
  const instock = list.filter((o) => !isCvsOfferSoldOut(o)).sort(byFaceValue);
  const soldout = list.filter((o) => isCvsOfferSoldOut(o)).sort(byFaceValue);
  return [...instock, ...soldout];
}

export function extractCvsCoupons(body) {
  if (!body || typeof body !== "object") return [];
  const pools = [body.coupons, body.delivered, body.items, body.codes];
  for (const p of pools) {
    if (Array.isArray(p) && p.length) return p;
  }
  return [];
}

export function woolixCvsOrderId(body) {
  if (!body || typeof body !== "object") return "";
  return String(body.order_id || body.id || "").trim();
}