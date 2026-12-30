import { getMergedBrands, getSyncMeta } from "./brand-sync.mjs";
import { getWoolixOfflineMeta, isWoolixOfflineSlug } from "./woolix-offline.mjs";

export function listAdminFoodBrands(extraFromStoreConfig = []) {
  const brands = getMergedBrands(extraFromStoreConfig);
  return brands
    .map((b) => {
      const paused = isWoolixOfflineSlug(b.slug);
      const fulfill = Array.isArray(b.fulfill) ? b.fulfill : [];
      return {
        slug: b.slug,
        name: b.name || b.slug,
        max: b.max ?? null,
        fulfill,
        auto_added: !!b.autoAdded,
        woolix_status: paused ? "paused" : "active",
        woolix_label: paused ? "Paused (Woolix)" : "Active (Woolix)",
        storefront: paused ? "off" : "on",
        storefront_label: paused ? "Hidden from orders" : "Customers can order",
      };
    })
    .sort((a, b) => {
      if (a.woolix_status !== b.woolix_status) return a.woolix_status === "active" ? -1 : 1;
      return String(a.name).localeCompare(String(b.name));
    });
}

export function adminBrandsPayload(extraFromStoreConfig = []) {
  const brands = listAdminFoodBrands(extraFromStoreConfig);
  const meta = getSyncMeta();
  const offline = getWoolixOfflineMeta();
  return {
    brands,
    summary: {
      total: brands.length,
      active: brands.filter((b) => b.woolix_status === "active").length,
      paused: brands.filter((b) => b.woolix_status === "paused").length,
      brands_synced_at: meta?.syncedAt || null,
      offline_synced_at: offline?.syncedAt || meta?.offlineSyncedAt || null,
      openapi_url: meta?.openapiUrl || "https://woolixdoc.com/openapi.json",
    },
  };
}