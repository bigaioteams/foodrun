export function roundPrice(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0;
  return Math.round(x * 100) / 100;
}

export function defaultCvsConfig() {
  return { markupPercent: 0, prices: {} };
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
  const markup = Number(x.markupPercent);
  return {
    markupPercent: Number.isFinite(markup) && markup >= 0 ? markup : 0,
    prices,
  };
}

/** Woolix wholesale USD for one coupon (field names vary by API version). */
export function woolixOfferCostUsd(woolixOffer) {
  const o = woolixOffer || {};
  for (const key of ["price_usd", "price", "cost_usd", "cost"]) {
    const n = Number(o[key]);
    if (Number.isFinite(n) && n >= 0) return roundPrice(n);
  }
  return 0;
}

/** Customer USD price for one coupon. */
export function customerPriceForOffer(woolixOffer, cvsCfg) {
  const o = woolixOffer || {};
  const key = String(o.offer ?? "");
  const fixed = cvsCfg?.prices?.[key];
  if (fixed != null && Number.isFinite(Number(fixed))) return roundPrice(fixed);
  const base = woolixOfferCostUsd(o);
  if (!Number.isFinite(base) || base <= 0) return 0;
  const markup = Number(cvsCfg?.markupPercent) || 0;
  return roundPrice(base * (1 + markup / 100));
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