import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { applyOfflineFromOpenApi, isWoolixOfflineSlug } from "./woolix-offline.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const CATALOG_FILE = path.join(ROOT, "data", "brand-catalog.json");
let runtimeDataDir = null;

/** Prefer FOODRUN_DATA_DIR on Render so synced brands survive deploys. */
export function configureBrandSyncPaths({ dataDir } = {}) {
  if (dataDir) runtimeDataDir = path.resolve(String(dataDir));
}

function dataRoot() {
  return runtimeDataDir || path.join(ROOT, "data");
}

function brandsFile() {
  return path.join(dataRoot(), "brands.json");
}

function metaFile() {
  return path.join(dataRoot(), "brands-sync.json");
}
const OPENAPI_URL = process.env.WOOLIX_OPENAPI_URL || "https://woolixdoc.com/openapi.json";

/** Woolix accepts many aliases; we probe one canonical slug per chain. */
const ALIAS_TO_CANONICAL = {
  sevennow: "7now",
  fiveguys: "fg",
  redrobin: "rr",
  tropicalsmoothie: "tsc",
  peetscoffee: "peets",
  peet: "peets",
  mendocinofarms: "mendocino",
  mendo: "mendocino",
  wingstop: "ws",
  carlsjr: "cj",
  smoothieking: "sk",
  chili: "chilis",
  chilisgrill: "chilis",
  mellow: "mellowmushroom",
  denny: "dennys",
  applebee: "applebees",
  applebeesgrill: "applebees",
  bonefish: "bonefishgrill",
  cooper: "coopershawk",
  chw: "coopershawk",
  fleming: "flemings",
  flemingssteakhouse: "flemings",
  pilotflyingj: "pilot",
  flyingj: "pilot",
  dnb: "daveandbusters",
  davebusters: "daveandbusters",
  carrabba: "carrabbas",
  carrabbasitalian: "carrabbas",
  outbacksteakhouse: "outback",
  tgi: "tgifridays",
  fridays: "tgifridays",
  pfchang: "pfchangs",
  pf: "pfchangs",
  californiapizzakitchen: "cpk",
};

function humanName(slug) {
  return slug
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/-/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function loadCatalog() {
  try {
    return JSON.parse(fs.readFileSync(CATALOG_FILE, "utf8"));
  } catch {
    return [];
  }
}

/** Non-restaurant Woolix verticals — never treat as FoodRun chains. */
const NON_FOOD_API_PREFIXES = new Set([
  "wonder",
  "cvs",
  "ikea",
  "ic",
  "instacart",
  "cart",
  "ueaco",
]);

function foodBrandEnum(spec) {
  const en = spec?.components?.parameters?.FoodBrandPath?.schema?.enum;
  return Array.isArray(en) ? en.filter((v) => typeof v === "string") : [];
}

/** Only Woolix “Food Pickup” brands (`FoodBrandPath` enum), not other doc tags (Chick-fil-A, Insomnia, etc.). */
function extractSlugsFromOpenAPI(spec) {
  const slugs = new Set();
  for (const v of foodBrandEnum(spec)) {
    const slug = toCanonical(v);
    if (NON_FOOD_API_PREFIXES.has(slug)) continue;
    slugs.add(v);
  }
  return [...slugs];
}

export function isFoodPickupSlug(slug, specOrEnum) {
  const raw = String(slug || "").toLowerCase();
  const canon = toCanonical(raw);
  if (NON_FOOD_API_PREFIXES.has(canon)) return false;
  const en =
    Array.isArray(specOrEnum) ? specOrEnum
    : specOrEnum?.components?.parameters?.FoodBrandPath?.schema?.enum;
  if (!Array.isArray(en)) return false;
  return en.some((v) => toCanonical(String(v).toLowerCase()) === canon);
}

function toCanonical(slug) {
  return ALIAS_TO_CANONICAL[slug] || slug;
}

function mergeBrands(catalog, discoveredSlugs) {
  const bySlug = new Map(catalog.map((b) => [b.slug, { ...b }]));
  const canonicalFromApi = new Set(discoveredSlugs.map(toCanonical));

  for (const raw of discoveredSlugs) {
    const slug = toCanonical(raw);
    if (bySlug.has(slug)) continue;
    bySlug.set(slug, {
      slug,
      name: humanName(slug),
      mark: slug.slice(0, 2).toUpperCase(),
      domain: "",
      grad: ["#ff7a45", "#ffb347"],
      fulfill: ["pickup"],
      max: 200,
      autoAdded: true,
    });
  }

  // Drop catalog entries that are pure aliases of another row
  for (const [slug, b] of [...bySlug]) {
    const canon = toCanonical(slug);
    if (canon !== slug && bySlug.has(canon)) bySlug.delete(slug);
  }

  const list = [...bySlug.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { list, canonicalFromApi: canonicalFromApi.size };
}

export async function syncBrandsFromWoolix() {
  const res = await fetch(OPENAPI_URL, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`OpenAPI fetch failed: HTTP ${res.status}`);
  const spec = await res.json();
  const discovered = extractSlugsFromOpenAPI(spec);
  const catalog = loadCatalog();
  const prevSlugs = new Set();
  const bf = brandsFile();
  if (fs.existsSync(bf)) {
    try {
      for (const b of JSON.parse(fs.readFileSync(bf, "utf8"))) {
        prevSlugs.add(toCanonical(String(b.slug || "").toLowerCase()));
      }
    } catch {
      /* ignore */
    }
  }
  const { list, canonicalFromApi } = mergeBrands(catalog, discovered);
  fs.mkdirSync(dataRoot(), { recursive: true });
  fs.writeFileSync(bf, JSON.stringify(list, null, 2));
  const newSlugs = list
    .filter((b) => !prevSlugs.has(toCanonical(String(b.slug || "").toLowerCase())))
    .map((b) => b.slug);
  const meta = {
    syncedAt: new Date().toISOString(),
    openapiUrl: OPENAPI_URL,
    rawSlugCount: discovered.length,
    canonicalCount: canonicalFromApi,
    brandCount: list.length,
    newSlugs,
  };
  const offline = applyOfflineFromOpenApi(spec);
  meta.offlineCount = offline.offlineCount;
  meta.offlineSyncedAt = offline.syncedAt;
  meta.orderableCount = list.filter((b) => !isWoolixOfflineSlug(b.slug)).length;
  fs.writeFileSync(metaFile(), JSON.stringify(meta, null, 2));
  return meta;
}

export function getMergedBrands(extraFromStoreConfig = []) {
  let base = loadCatalog();
  const bf = brandsFile();
  if (fs.existsSync(bf)) {
    try {
      base = JSON.parse(fs.readFileSync(bf, "utf8"));
    } catch {
      /* use catalog */
    }
  }
  const map = new Map();
  for (const b of base) {
    const slug = toCanonical(String(b.slug).toLowerCase());
    map.set(slug, { ...map.get(slug), ...b, slug });
  }
  for (const raw of extraFromStoreConfig) {
    if (!raw?.slug) continue;
    const slug = toCanonical(String(raw.slug).toLowerCase());
    map.set(slug, { ...map.get(slug), ...raw, slug });
  }
  for (const [slug] of [...map]) {
    const canon = toCanonical(slug);
    if (canon !== slug && map.has(canon)) map.delete(slug);
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function getSyncMeta() {
  try {
    return JSON.parse(fs.readFileSync(metaFile(), "utf8"));
  } catch {
    return null;
  }
}