import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { backupFileIfExists } from "./data-guard.mjs";
import { mergeOrderPatch } from "./order-balance.mjs";
import { cryptoRefundSnapshot, findPendingByJobId } from "./crypto-checkout.mjs";

function ordersFile(dataDir) {
  return path.join(dataDir, "orders.json");
}

export function readOrdersList(dataDir) {
  const f = ordersFile(dataDir);
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return [];
  }
}

export function writeOrdersList(dataDir, list) {
  const f = ordersFile(dataDir);
  backupFileIfExists(f);
  const tmp = f + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(list.slice(0, 10_000), null, 2));
  fs.renameSync(tmp, f);
}

/** Build a persisted order row from a NOWPayments pending checkout. */
export function buildOrderFromPending(p, overrides = {}) {
  if (!p) return { ...overrides };
  const meta = p.meta && typeof p.meta === "object" ? p.meta : {};
  const snap = cryptoRefundSnapshot(p) || {};
  const userId = p.user_id || meta.user_id || "";
  const userEmail = p.user_email || meta.user_email || "";
  return {
    job_id: overrides.job_id != null ? String(overrides.job_id) : p.job_id ? String(p.job_id) : "",
    status: overrides.status || (p.job_id ? "placed" : "awaiting_crypto"),
    zip: meta.zip || "",
    brand: meta.brand || "",
    brand_name: meta.brand_name || "",
    store_name: meta.store_name || "",
    mode: meta.mode || "",
    customer_name: meta.customer_name || "",
    customer_total:
      meta.customer_total != null && String(meta.customer_total).trim() !== ""
        ? String(meta.customer_total)
        : p.price_amount != null && Number(p.price_amount) > 0
          ? String(p.price_amount)
          : "",
    items_summary: meta.items_summary || "",
    payment_method: "crypto",
    user_id: userId,
    user_email: userEmail,
    crypto_amount_usd: p.price_amount,
    crypto_payment_status: p.payment_status || "",
    ...snap,
    ...overrides,
  };
}

export function enrichOrderWithPendingCrypto(dataDir, entry) {
  if (!entry?.job_id) return entry;
  const snap = cryptoRefundSnapshot(findPendingByJobId(dataDir, entry.job_id));
  if (!snap) return entry;
  return { ...entry, ...snap, payment_method: entry.payment_method || "crypto" };
}

export function upsertOrder(dataDir, patch) {
  let entry = {
    id: patch.id || randomUUID(),
    logged_at: patch.logged_at || new Date().toISOString(),
    job_id: patch.job_id != null ? String(patch.job_id) : "",
    status: patch.status || "placed",
    error: patch.error || "",
    ...patch,
  };
  entry = enrichOrderWithPendingCrypto(dataDir, entry);

  let list = readOrdersList(dataDir);
  const jid = entry.job_id ? String(entry.job_id) : "";
  const cid = entry.crypto_checkout_id ? String(entry.crypto_checkout_id) : "";
  let ix = jid ? list.findIndex((o) => String(o.job_id) === jid) : -1;
  if (ix < 0 && cid) ix = list.findIndex((o) => String(o.crypto_checkout_id) === cid);
  if (ix >= 0) list[ix] = mergeOrderPatch(list[ix], entry);
  else list.unshift(entry);
  writeOrdersList(dataDir, list);
  return list[ix >= 0 ? ix : 0];
}