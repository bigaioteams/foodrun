const DEFAULT_MAX_MI =
  Number(process.env.FOODRUN_MAX_STORE_DISTANCE_MI) > 0
    ? Number(process.env.FOODRUN_MAX_STORE_DISTANCE_MI)
    : 25;

function normZip(z) {
  return String(z || "")
    .replace(/\D/g, "")
    .slice(0, 5);
}

export function parseStateFromStoreName(name) {
  const m = String(name || "").match(/,\s*([A-Z]{2})\s*$/);
  return m ? m[1].toUpperCase() : "";
}

function storeStateAbbr(st) {
  const from = String(st.state || "")
    .trim()
    .toUpperCase();
  if (/^[A-Z]{2}$/.test(from)) return from;
  return parseStateFromStoreName(st.name);
}

/**
 * Keep stores Woolix considers near this ZIP.
 * Real mileage when distance &gt; 0; exact store ZIP; or same US state for rows with distance 0 (Bahia Bowls).
 */
export function filterStoresNearZip(stores, zip, opts = {}) {
  const list = Array.isArray(stores) ? stores : [];
  const tz = normZip(zip);
  const max = Number(opts.maxMi ?? DEFAULT_MAX_MI);
  const cap = Number.isFinite(max) && max > 0 ? max : DEFAULT_MAX_MI;
  const zipState = String(opts.zipState || "")
    .toUpperCase()
    .slice(0, 2);

  const kept = list.filter((st) => {
    const d = Number(st.distance);
    if (Number.isFinite(d) && d > 0) return d <= cap;
    const sz = normZip(st.zip);
    if (sz.length === 5 && tz.length === 5 && sz === tz) return true;
    if (zipState) {
      const stSt = storeStateAbbr(st);
      if (stSt && stSt === zipState) return true;
    }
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