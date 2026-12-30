const cache = new Map();

function normZip(z) {
  return String(z || "")
    .replace(/\D/g, "")
    .slice(0, 5);
}

/** US ZIP → two-letter state (cached). Used for Bahia-style store rows with no distance/address. */
export async function resolveUsZipStateAbbr(zip) {
  const z = normZip(zip);
  if (z.length !== 5) return null;
  if (cache.has(z)) return cache.get(z);
  try {
    const r = await fetch(`https://api.zippopotam.us/us/${z}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) {
      cache.set(z, null);
      return null;
    }
    const d = await r.json();
    const st = d.places?.[0]?.["state abbreviation"] || null;
    const abbr = st ? String(st).toUpperCase().slice(0, 2) : null;
    cache.set(z, abbr);
    return abbr;
  } catch {
    cache.set(z, null);
    return null;
  }
}