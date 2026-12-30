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

/** Customer USD price for one coupon. */
export function customerPriceForOffer(woolixOffer, cvsCfg) {
  const o = woolixOffer || {};
  const key = String(o.offer ?? "");
  const fixed = cvsCfg?.prices?.[key];
  if (fixed != null && Number.isFinite(Number(fixed))) return roundPrice(fixed);
  const base = Number(o.price_usd);
  if (!Number.isFinite(base)) return 0;
  const markup = Number(cvsCfg?.markupPercent) || 0;
  return roundPrice(base * (1 + markup / 100));
}

export function normalizeCvsPurchasePatch(patch) {
  if (!patch || typeof patch !== "object") return null;
  const cvs = mergeCvsConfig(patch);
  if (cvs.markupPercent > 500) throw new Error("CVS markup must be 500% or less.");
  return cvs;
}

/** In-stock first, then by coupon face value; sold out at the bottom. */
export function sortCvsOffersForDisplay(offers) {
  const list = Array.isArray(offers) ? [...offers] : [];
  return list.sort((a, b) => {
    const soldA = !!a.sold_out || a.available === 0;
    const soldB = !!b.sold_out || b.available === 0;
    if (soldA !== soldB) return soldA ? 1 : -1;
    return (Number(a.offer) || 0) - (Number(b.offer) || 0);
  });
}

export function extractCvsCoupons(body) {
  if (!body || typeof body !== "object") return [];
  const pools = [body.coupons, body.delivered, body.items, body.codes];
  for (const p of pools) {
    if (Array.isArray(p) && p.length) return p;
  }
  return [];
}