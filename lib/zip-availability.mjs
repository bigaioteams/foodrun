import fs from "fs";
import path from "path";
import { filterStoresNearZip } from "./store-near-zip.mjs";
import { resolveUsZipStateAbbr } from "./us-zip-state.mjs";

const DEFAULT_TTL_MS = Number(process.env.ZIP_CACHE_TTL_MS) || 4 * 60 * 60 * 1000;
const CONCURRENCY = Math.min(24, Math.max(4, Number(process.env.ZIP_PROBE_CONCURRENCY) || 16));

const inflight = new Map();

function cacheFile(dataDir) {
  return path.join(dataDir, "zip-cache.json");
}

function readCacheFile(dataDir) {
  const f = cacheFile(dataDir);
  if (!fs.existsSync(f)) return {};
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return {};
  }
}

function writeCacheFile(dataDir, obj) {
  const keys = Object.keys(obj);
  if (keys.length > 400) {
    const sorted = keys
      .map((k) => ({ k, at: obj[k]?.at || "" }))
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))
      .slice(0, 300);
    const next = {};
    for (const { k } of sorted) next[k] = obj[k];
    obj = next;
  }
  fs.writeFileSync(cacheFile(dataDir), JSON.stringify(obj));
}

function slimStore(st) {
  return {
    id: st.id ?? st.store_id,
    name: st.name,
    addr: st.addr ?? st.address,
    city: st.city,
    state: st.state,
    zip: st.zip,
    distance: st.distance,
    pickup_available: st.pickup_available,
    can_deliver: st.can_deliver,
    supports_dispatch: st.supports_dispatch,
    is_open_now: st.is_open_now,
    has_open_status: st.has_open_status,
    pickup_available_time: st.pickup_available_time,
    minimum_delivery_order: st.minimum_delivery_order,
  };
}

async function mapPool(list, limit, fn) {
  const out = new Array(list.length);
  let i = 0;
  const run = async () => {
    while (i < list.length) {
      const j = i++;
      out[j] = await fn(list[j], j);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, run));
  return out;
}

async function probeBrand(apiBase, apiKey, slug, zip, zipState) {
  const url = `${apiBase.replace(/\/$/, "")}/${slug}/api/v1/stores?zip=${encodeURIComponent(zip)}&limit=8`;
  try {
    const r = await fetch(url, {
      headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` },
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return { slug, stores: [] };
    const raw = (d && d.stores) || [];
    const slim = raw.map(slimStore).filter((s) => s.id);
    return { slug, stores: filterStoresNearZip(slim, zip, { zipState }) };
  } catch {
    return { slug, stores: [] };
  }
}

/**
 * @param {object} ctx
 * @param {string} ctx.zip
 * @param {string} ctx.apiBase
 * @param {string} ctx.apiKey
 * @param {string} ctx.dataDir
 * @param {string[]} ctx.slugs
 */
export async function getZipAvailability(ctx) {
  const zip = String(ctx.zip || "").trim();
  if (!/^\d{5}$/.test(zip)) throw new Error("Invalid ZIP");
  if (!ctx.apiKey) throw new Error("FOODRUN_API_KEY is not set");

  const slugs = (ctx.slugs || []).map((s) => String(s).toLowerCase()).filter(Boolean);
  const ttl = Number(ctx.ttlMs) > 0 ? Number(ctx.ttlMs) : DEFAULT_TTL_MS;
  const dataDir = ctx.dataDir;
  const now = Date.now();

  const zipState = await resolveUsZipStateAbbr(zip);
  const slugsFp = slugs.slice().sort().join(",");
  const disk = readCacheFile(dataDir);
  const hit = disk[zip];
  if (
    hit &&
    hit.at &&
    now - Date.parse(hit.at) < ttl &&
    hit.avail &&
    hit.slugs_fp === slugsFp &&
    hit.zip_state === zipState
  ) {
    const avail = {};
    for (const [slug, stores] of Object.entries(hit.avail)) {
      const filtered = filterStoresNearZip(stores, zip, { zipState });
      if (filtered.length) avail[slug] = filtered;
    }
    return {
      zip,
      state: zipState,
      cached: true,
      age_seconds: Math.round((now - Date.parse(hit.at)) / 1000),
      brand_count: Object.keys(avail).length,
      avail,
    };
  }

  const key = `zip:${zip}`;
  if (inflight.has(key)) return inflight.get(key);

  const work = (async () => {
    const results = await mapPool(slugs, CONCURRENCY, (slug) =>
      probeBrand(ctx.apiBase, ctx.apiKey, slug, zip, zipState)
    );
    const avail = {};
    for (const r of results) {
      if (r.stores?.length) avail[r.slug] = r.stores;
    }
    disk[zip] = { at: new Date().toISOString(), avail, slugs_fp: slugsFp, zip_state: zipState };
    try {
      writeCacheFile(dataDir, disk);
    } catch {
      /* ephemeral disk */
    }
    return {
      zip,
      state: zipState,
      cached: false,
      age_seconds: 0,
      brand_count: Object.keys(avail).length,
      avail,
    };
  })();

  inflight.set(key, work);
  try {
    return await work;
  } finally {
    inflight.delete(key);
  }
}