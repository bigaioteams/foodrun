/**
 * Woolix CVS coupons expose expiration text only — no live “still valid at register” API.
 */

export function parseCvsExpiration(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const isEdt = /\bEDT\b/i.test(s);
  const tz = isEdt ? "-04:00" : "-05:00";
  const m = s.match(
    /^(\d{4}-\d{2}-\d{2})\s+(\d{1,2}):(\d{2})\s*(AM|PM)\b/i
  );
  if (m) {
    const [, ymd, h, min, ap] = m;
    let hour = Number(h);
    if (!Number.isFinite(hour)) return null;
    const apU = String(ap).toUpperCase();
    if (apU === "PM" && hour < 12) hour += 12;
    if (apU === "AM" && hour === 12) hour = 0;
    const iso = `${ymd}T${String(hour).padStart(2, "0")}:${min}:00${tz}`;
    const d = new Date(iso);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  const d = new Date(s);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** @returns {{ state: 'valid'|'expired'|'unknown', label: string, expiration: string, expiresAt?: string }} */
export function cvsCouponValidity(coupon, now = new Date()) {
  const expiration = String(coupon?.expiration || coupon?.expiration_date || "").trim();
  const at = parseCvsExpiration(expiration);
  if (!at) {
    return {
      state: "unknown",
      label: expiration ? `Expiration: ${expiration}` : "Expiration not on file",
      expiration,
    };
  }
  if (now.getTime() <= at.getTime()) {
    return {
      state: "valid",
      label: `Valid until ${expiration}`,
      expiration,
      expiresAt: at.toISOString(),
    };
  }
  return {
    state: "expired",
    label: `Expired · was ${expiration}`,
    expiration,
    expiresAt: at.toISOString(),
  };
}

export function enrichCouponsWithValidity(coupons, now = new Date()) {
  return (coupons || []).map((c) => ({
    ...c,
    validity: cvsCouponValidity(c, now),
  }));
}