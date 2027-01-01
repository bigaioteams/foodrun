import { readPending, writePending } from "./crypto-checkout.mjs";
import { readOrdersList, writeOrdersList } from "./orders-store.mjs";

const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000;

export function pendingCryptoTtlMs() {
  const n = Number(process.env.PENDING_CRYPTO_TTL_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TTL_MS;
}

function rowAgeMs(row, atField = "logged_at") {
  const t = Date.parse(row?.[atField] || row?.created_at || "");
  return Number.isFinite(t) ? Date.now() - t : pendingCryptoTtlMs() + 1;
}

/** Drop entries older than TTL from pending-crypto.json. */
export function pruneStalePendingCrypto(dataDir, opts = {}) {
  const ttl = opts.ttlMs ?? pendingCryptoTtlMs();
  const list = readPending(dataDir);
  const keep = [];
  const removed = [];
  for (const p of list) {
    if (rowAgeMs(p, "created_at") <= ttl) {
      keep.push(p);
      continue;
    }
    removed.push(p);
  }
  if (removed.length) writePending(dataDir, keep);
  return { removed: removed.length, checkoutIds: removed.map((p) => p.id) };
}

/** Clear open crypto checkouts (no Woolix job yet) from disk — admin/deploy backlog sweep. */
export function pruneOpenCryptoCheckouts(dataDir) {
  const list = readPending(dataDir);
  const keep = list.filter((p) => String(p.job_id || "").trim());
  const pendingRemoved = list.length - keep.length;
  if (pendingRemoved) writePending(dataDir, keep);

  const orders = readOrdersList(dataDir);
  const next = [];
  let ordersRemoved = 0;
  for (const o of orders) {
    const st = String(o.status || "").toLowerCase();
    const open = !String(o.job_id || "").trim();
    if (open && (st === "awaiting_crypto" || st === "crypto_paid")) {
      ordersRemoved++;
      continue;
    }
    next.push(o);
  }
  if (ordersRemoved) writeOrdersList(dataDir, next);
  return { pending_removed: pendingRemoved, orders_removed: ordersRemoved };
}

/** Remove stale awaiting-crypto rows from the order log (no Woolix job). */
export function pruneStaleAwaitingOrders(dataDir, opts = {}) {
  const ttl = opts.ttlMs ?? pendingCryptoTtlMs();
  const list = readOrdersList(dataDir);
  const checkoutIds = new Set();
  const next = [];
  let removed = 0;
  for (const o of list) {
    const st = String(o.status || "").toLowerCase();
    const pendingish = st === "awaiting_crypto" || st === "crypto_paid";
    const noJob = !String(o.job_id || "").trim();
    if (pendingish && noJob && rowAgeMs(o) > ttl) {
      removed++;
      if (o.crypto_checkout_id) checkoutIds.add(String(o.crypto_checkout_id));
      continue;
    }
    next.push(o);
  }
  if (removed) writeOrdersList(dataDir, next);
  return { removed, checkoutIds: [...checkoutIds] };
}

export function runStaleCryptoCleanup(dataDir, opts = {}) {
  const orders = pruneStaleAwaitingOrders(dataDir, opts);
  const pending = pruneStalePendingCrypto(dataDir, opts);
  return {
    ttl_hours: (opts.ttlMs ?? pendingCryptoTtlMs()) / (60 * 60 * 1000),
    orders_removed: orders.removed,
    pending_removed: pending.removed,
  };
}

/** Open backlog sweep + 6h TTL pass (used on boot and admin order refresh). */
export function runFullCryptoCleanup(dataDir, opts = {}) {
  const open = pruneOpenCryptoCheckouts(dataDir);
  const stale = runStaleCryptoCleanup(dataDir, opts);
  return { open, stale };
}