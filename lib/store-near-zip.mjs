const DEFAULT_MAX_MI =
  Number(process.env.FOODRUN_MAX_STORE_DISTANCE_MI) > 0
    ? Number(process.env.FOODRUN_MAX_STORE_DISTANCE_MI)
    : 25;

function normZip(z) {
  return String(z || "")
    .replace(/\D/g, "")
    .slice(0, 5);
}

/**
 * Keep stores Woolix considers near this ZIP. Prefer API distance; fall back to exact store ZIP match.
 */
export function filterStoresNearZip(stores, zip, maxMi = DEFAULT_MAX_MI) {
  const list = Array.isArray(stores) ? stores : [];
  const tz = normZip(zip);
  const max = Number(maxMi);
  const cap = Number.isFinite(max) && max > 0 ? max : DEFAULT_MAX_MI;

  const kept = list.filter((st) => {
    const d = Number(st.distance);
    if (Number.isFinite(d)) return d <= cap;
    const sz = normZip(st.zip);
    if (sz.length === 5 && tz.length === 5) return sz === tz;
    return false;
  });

  kept.sort((a, b) => {
    const da = Number(a.distance);
    const db = Number(b.distance);
    const na = Number.isFinite(da) ? da : 9999;
    const nb = Number.isFinite(db) ? db : 9999;
    return na - nb;
  });

  return kept;
}

export function getMaxStoreDistanceMi() {
  return DEFAULT_MAX_MI;
}