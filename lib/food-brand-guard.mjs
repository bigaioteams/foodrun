import { isWoolixOfflineSlug } from "./woolix-offline.mjs";

export const FOOD_BRAND_OFFLINE_MESSAGE =
  "This restaurant chain is temporarily unavailable for orders.";

export function woolixPayloadBrand(payload) {
  if (!payload || typeof payload !== "object") return "";
  return String(payload.brand || payload.brand_slug || payload.vendor || "").trim();
}

export function assertFoodBrandOrderable(slug) {
  if (!slug) return;
  if (isWoolixOfflineSlug(slug)) {
    const err = new Error(FOOD_BRAND_OFFLINE_MESSAGE);
    err.code = "BRAND_OFFLINE";
    err.status = 503;
    throw err;
  }
}

export function assertWoolixPayloadOrderable(payload) {
  assertFoodBrandOrderable(woolixPayloadBrand(payload));
}

export function proxyPathBrandSlug(pathAndQuery) {
  const sub = String(pathAndQuery || "").split("?")[0];
  const m = sub.match(/^\/([a-z0-9][a-z0-9_-]*)\//i);
  return m ? m[1].toLowerCase() : "";
}