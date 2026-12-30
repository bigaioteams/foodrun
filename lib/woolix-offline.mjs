import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { normBrandKey } from "./brand-slugs.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
let runtimeDataDir = null;

export function configureWoolixOfflinePaths({ dataDir } = {}) {
  if (dataDir) runtimeDataDir = path.resolve(String(dataDir));
}

function cacheFile() {
  return path.join(runtimeDataDir || path.join(ROOT, "data"), "woolix-offline.json");
}
const OPENAPI_URL = process.env.WOOLIX_OPENAPI_URL || "https://woolixdoc.com/openapi.json";

/** Last-resort if OpenAPI + cache are unavailable (boot before first sync). */
const FALLBACK_OFFLINE = [
  "applebees", "applebee", "bonefish", "bonefishgrill", "carrabbas", "cj", "carlsjr", "hardees",
  "ws", "wingstop", "sk", "smoothieking", "cs", "coldstone", "pilot", "pilotflyingj",
  "pfchangs", "pfchang", "pf", "cpk", "californiapizzakitchen", "tgifridays", "outback",
  "outbacksteakhouse", "daveandbusters", "coopershawk", "flemings", "fleming", "flemingssteakhouse",
];

let offlineCanonical = null;

function normKey(slug) {
  return normBrandKey(slug);
}

function loadCache() {
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile(), "utf8"));
    if (Array.isArray(c.slugs) && c.slugs.length) return c;
  } catch {
    /* no cache */
  }
  return null;
}

function persistCache(payload) {
  try {
    const f = cacheFile();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(payload, null, 2));
  } catch (e) {
    console.warn("woolix-offline cache write:", e.message);
  }
}

function setOfflineSlugs(rawSlugs, syncedAt) {
  const set = new Set();
  for (const s of rawSlugs || []) {
    const n = normKey(s);
    if (n) set.add(n);
  }
  offlineCanonical = set;
  persistCache({ syncedAt: syncedAt || new Date().toISOString(), slugs: [...set].sort() });
}

function ensureLoaded() {
  if (offlineCanonical) return;
  const c = loadCache();
  if (c) {
    offlineCanonical = new Set();
    for (const s of c.slugs) {
      const n = normKey(s);
      if (n) offlineCanonical.add(n);
    }
    return;
  }
  offlineCanonical = new Set(FALLBACK_OFFLINE.map(normKey));
}

/**
 * Parse Woolix OpenAPI markdown tables for chains marked temporarily offline.
 */
export function extractOfflineSlugsFromOpenApi(spec) {
  const slugs = new Set();
  const texts = [];
  function walk(o) {
    if (typeof o === "string") texts.push(o);
    else if (o && typeof o === "object") {
      for (const v of Object.values(o)) walk(v);
    }
  }
  walk(spec);

  const slugRe = /`([a-z0-9][a-z0-9_-]*)`/gi;

  for (const text of texts) {
    if (!/temporarily offline/i.test(text)) continue;
    const compact = /Temporarily offline:\s*([^."`\n][^.\n]{0,2000})/gi;
    let block;
    while ((block = compact.exec(text))) {
      let m;
      while ((m = slugRe.exec(block[1]))) slugs.add(m[1].toLowerCase());
    }
    for (const line of text.split("\n")) {
      if (!line.includes("|") || !/temporarily offline/i.test(line)) continue;
      const parts = line.split("|").map((s) => s.trim());
      if (parts.length < 4) continue;
      const slugColumn = parts[2] || "";
      const fulfillCol = parts[3] || "";
      if (!/temporarily offline/i.test(line) && !/temporarily offline/i.test(fulfillCol)) continue;
      let m;
      slugRe.lastIndex = 0;
      while ((m = slugRe.exec(slugColumn))) slugs.add(m[1].toLowerCase());
    }
  }

  return { slugs: [...slugs], syncedAt: new Date().toISOString() };
}

export function applyOfflineFromOpenApi(spec) {
  const { slugs, syncedAt } = extractOfflineSlugsFromOpenApi(spec);
  if (!slugs.length) {
    console.warn("woolix-offline: OpenAPI had no offline slugs — keeping previous list");
    ensureLoaded();
    return { offlineCount: offlineCanonical.size, slugs: [...offlineCanonical], syncedAt: loadCache()?.syncedAt };
  }
  setOfflineSlugs(slugs, syncedAt);
  return { offlineCount: slugs.length, slugs, syncedAt };
}

export async function refreshWoolixOfflineFromNetwork() {
  const res = await fetch(OPENAPI_URL, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`OpenAPI fetch failed: HTTP ${res.status}`);
  const spec = await res.json();
  return applyOfflineFromOpenApi(spec);
}

export function isWoolixOfflineSlug(slug) {
  ensureLoaded();
  const n = normKey(slug);
  if (!n) return false;
  return offlineCanonical.has(n);
}

export function getWoolixOfflineMeta() {
  ensureLoaded();
  const c = loadCache();
  return {
    syncedAt: c?.syncedAt || null,
    offlineCount: offlineCanonical.size,
    slugs: [...offlineCanonical].sort(),
  };
}

ensureLoaded();