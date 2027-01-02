/**
 * AioGrub site server — static files + Woolix proxy + order log + admin API.
 * Set FOODRUN_API_KEY and FOODRUN_ADMIN_PASS in .env or environment.
 */
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { randomUUID } from "crypto";
import {
  configureBrandSyncPaths,
  syncBrandsFromWoolix,
  getMergedBrands,
  getSyncMeta,
} from "./lib/brand-sync.mjs";
import { adminBrandsPayload } from "./lib/admin-brands.mjs";
import { cvsPurchaseCtx, purchaseCvsFromWoolix } from "./lib/cvs-purchase-core.mjs";
import {
  CHEVRON_OFFER_CODE,
  customerPriceForChevronOffer,
  mergeChevronConfig,
  normalizeChevronPurchasePatch,
} from "./lib/chevron-pricing.mjs";
import {
  cfaDeliverableFromReceipt,
  cfaRewardKey,
  cfaMenuRetailUsd,
  customerPriceForCfaReward,
  mapCfaRewardsForStore,
  mergeCfaConfig,
  normalizeCfaPurchasePatch,
  cfaWholesaleUsd,
} from "./lib/cfa-pricing.mjs";
import {
  fetchCfaOptions,
  fetchCfaRewards,
  fetchCfaStores,
  fetchCfaWoolixOrder,
  placeCfaWoolixOrder,
  streamCfaQrPng,
} from "./lib/cfa-woolix.mjs";
import {
  findCfaRewardDetail,
  fulfillRewardsCryptoPurchase,
  quoteRewardsCheckout,
} from "./lib/rewards-crypto-fulfill.mjs";
import {
  fetchRewardsOffersUpstream,
  fetchRewardsWoolixOrderById,
  placeRewardsWoolixOrder,
} from "./lib/woolix-rewards-api.mjs";
import { configureWoolixOfflinePaths, isWoolixOfflineSlug } from "./lib/woolix-offline.mjs";
import {
  assertFoodBrandOrderable,
  assertWoolixPayloadOrderable,
  FOOD_BRAND_OFFLINE_MESSAGE,
  proxyPathBrandSlug,
  woolixPayloadBrand,
} from "./lib/food-brand-guard.mjs";
import { isPlacedFoodStatus, normalizeWoolixStatus } from "./lib/woolix-status.mjs";
import { normalizeWoolixOrderPayload } from "./lib/cart-modifiers.mjs";
import { enrichOrderWoolixFields, woolixCreditsFromBody } from "./lib/order-woolix-meta.mjs";
import {
  customerPriceForOffer,
  cvsCreditsPerCoupon,
  extractCvsCoupons,
  woolixCvsOrderId,
  woolixCreditsFromObject,
  woolixOfferCostUsd,
  isCvsOfferSoldOut,
  mergeCvsConfig,
  normalizeCvsPurchasePatch,
  roundPrice,
  sortCvsOffersForDisplay,
} from "./lib/cvs-pricing.mjs";
import { enrichCouponsWithValidity } from "./lib/cvs-expiry.mjs";
import { normalizeMenuPayload } from "./lib/menu-pricing.mjs";
import {
  cryptoRefundSnapshot,
  finalizeCheckout,
  findPending,
  findPendingByJobId,
  markPendingFromIpn,
  readPending,
  startNowpaymentsCheckout,
  syncPendingPaymentFromProvider,
  upsertPending,
} from "./lib/crypto-checkout.mjs";
import {
  isAdminPayableStatus,
  isPaidStatus,
  nowpaymentsConfigured,
  verifyIpnSignature,
} from "./lib/nowpayments.mjs";
import {
  buildOrderFromPending,
  enrichOrderWithPendingCrypto,
  readOrdersList,
  upsertOrder,
  writeOrdersList,
} from "./lib/orders-store.mjs";
import { getZipAvailability } from "./lib/zip-availability.mjs";
import { runFullCryptoCleanup, runStaleCryptoCleanup } from "./lib/stale-crypto.mjs";
import { SITE_NAME } from "./lib/site-brand.mjs";
import {
  clearSessionCookieHeader,
  parseCookies,
  sessionCookieHeader,
  signSessionToken,
  verifySessionToken,
} from "./lib/auth.mjs";
import {
  adjustBalance,
  authenticateUser,
  createUser,
  creditBalance,
  deductBalance,
  exportUsersForConfig,
  findUserById,
  listUsers,
  publicUser,
  adminUserDetail,
  reconcileUsersWithConfig,
  restoreUsersFromBackup,
  setUsersChangedHook,
  clearUsersCache,
} from "./lib/users.mjs";
import { summarizeWoolixFromOrders, woolixCreditUsdRate } from "./lib/woolix-summary.mjs";
import { summarizeBusinessFromOrders } from "./lib/business-summary.mjs";
import {
  foodOrderStatusForCustomer,
  customerFacingMessage,
  foodOrderErrorForCustomer,
  publicLoggedOrder,
} from "./lib/customer-order-api.mjs";
import { mergeOrderPatch, refundBalanceForFailedJobInList } from "./lib/order-balance.mjs";
import {
  detectRenderDiskMount,
  hasMeaningfulContent,
  migrateLegacyDataFiles,
  tryEnsurePersistentDataDir,
  persistenceStatus,
} from "./lib/persistent-data.mjs";
import { backupFileIfExists, restoreFromBackupIfEmpty, safeCustomerAccountsPatch } from "./lib/data-guard.mjs";
import {
  recoverStoreConfigFromAlternateDirs,
  recoverUsersFromAlternateDirs,
} from "./lib/data-recovery.mjs";
import { readWoolixSnapshot, writeWoolixSnapshot } from "./lib/woolix-snapshot.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadEnvFile() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i < 1) continue;
    const k = t.slice(0, i).trim();
    const v = t.slice(i + 1).trim();
    if (process.env[k] === undefined) process.env[k] = v;
  }
}
loadEnvFile();

const LEGACY_DATA_DIR = path.join(__dirname, "data");

function resolveDataDir() {
  const legacyResolved = path.resolve(LEGACY_DATA_DIR);
  const onRender = !!(process.env.RENDER || process.env.RENDER_SERVICE_ID);
  const renderDisk = onRender ? detectRenderDiskMount() : null;
  const requested = process.env.FOODRUN_DATA_DIR
    ? path.resolve(process.env.FOODRUN_DATA_DIR)
    : legacyResolved;

  if (renderDisk) {
    const disk = path.resolve(renderDisk);
    if (requested !== disk) {
      console.warn(
        `${SITE_NAME}: FOODRUN_DATA_DIR is ${process.env.FOODRUN_DATA_DIR || "(repo ./data)"} but your Render disk is ${disk}. Using ${disk} for users/orders/config.`
      );
    }
    const attempt = tryEnsurePersistentDataDir(disk, { legacyDir: legacyResolved });
    if (!attempt.ok) {
      console.error("FATAL: Render disk not writable:", attempt.error?.message);
      process.exit(1);
    }
    for (const src of new Set([legacyResolved, requested])) {
      if (src !== disk) {
        const { migrated } = migrateLegacyDataFiles(disk, src);
        if (migrated.length) console.log(`Copied into disk from ${src}: ${migrated.join(", ")}`);
      }
    }
    return disk;
  }

  if (requested === legacyResolved) {
    tryEnsurePersistentDataDir(LEGACY_DATA_DIR);
    return LEGACY_DATA_DIR;
  }
  const attempt = tryEnsurePersistentDataDir(requested, { legacyDir: LEGACY_DATA_DIR });
  if (attempt.ok) return requested;
  const msg =
    `FOODRUN_DATA_DIR ${requested} not writable (${attempt.error?.message}). ` +
    "Add a Render disk at that mount path.";
  if (onRender && process.env.FOODRUN_DATA_DIR) {
    console.error("FATAL:", msg);
    process.exit(1);
  }
  console.error(msg + " Using ./data (ephemeral).");
  tryEnsurePersistentDataDir(LEGACY_DATA_DIR);
  return LEGACY_DATA_DIR;
}

const DATA_DIR = resolveDataDir();
configureBrandSyncPaths({ dataDir: DATA_DIR });
configureWoolixOfflinePaths({ dataDir: DATA_DIR });
const ORDERS_FILE = path.join(DATA_DIR, "orders.json");
const STORE_CONFIG_FILE = path.join(DATA_DIR, "store-config.json");
const PORT = Number(process.env.PORT || 3000);
const API_BASE = (process.env.FOODRUN_API_BASE || "https://woolix.net").replace(/\/$/, "");
const API_KEY = process.env.FOODRUN_API_KEY || "";
const ADMIN_PASS = process.env.FOODRUN_ADMIN_PASS || "admin123";
const PUBLIC_ORIGIN = (process.env.FOODRUN_PUBLIC_URL || process.env.PUBLIC_URL || "").replace(/\/$/, "");

const _persist = persistenceStatus(DATA_DIR);
if (_persist.ok) {
  console.log(`${SITE_NAME} persistent data: ${_persist.dataDir}${_persist.diskMount ? ` (disk mount)` : ""}`);
} else if (_persist.onRender) {
  console.error(`${SITE_NAME} persistence MISCONFIGURED:`, _persist.hint);
  if (_persist.mode === "misconfigured_render") process.exit(1);
  console.warn(`${SITE_NAME}: data will RESET on every deploy until disk + FOODRUN_DATA_DIR match. See DEPLOY.md`);
}
const USERS_FILE = path.join(DATA_DIR, "users.json");
function defaultPayments() {
  return {
    balance: { enabled: true },
    crypto: {
      enabled: true,
      mode: nowpaymentsConfigured() ? "nowpayments" : "manual",
      payCurrency: "",
      label: process.env.FOODRUN_CRYPTO_LABEL || "USDT",
      network: process.env.FOODRUN_CRYPTO_NETWORK || "TRC20",
      address: process.env.FOODRUN_CRYPTO_ADDRESS || "",
    },
    processor: { enabled: false, provider: "" },
  };
}
function mergePayments(p) {
  const d = defaultPayments();
  const x = p && typeof p === "object" ? p : {};
  return {
    balance: { ...d.balance, ...(x.balance || {}) },
    crypto: { ...d.crypto, ...(x.crypto || {}) },
    processor: { ...d.processor, ...(x.processor || {}) },
  };
}
function defaultStoreConfig() {
  return {
    discount: 50,
    overrides: {},
    brands: [],
    payments: defaultPayments(),
    cvs: { markupPercent: 0, prices: {} },
    config_updated_at: null,
  };
}

function bootStoreConfig() {
  const legacyResolved = path.resolve(LEGACY_DATA_DIR);
  const rec = recoverStoreConfigFromAlternateDirs(DATA_DIR, { legacyDir: legacyResolved });
  if (rec.recovered) console.log(`Store config recovered (${rec.from || "backup"})`);
  restoreFromBackupIfEmpty(STORE_CONFIG_FILE, () => !hasMeaningfulContent(STORE_CONFIG_FILE));
  if (!fs.existsSync(STORE_CONFIG_FILE) || !hasMeaningfulContent(STORE_CONFIG_FILE)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STORE_CONFIG_FILE, JSON.stringify(defaultStoreConfig(), null, 2));
  }
  const cfg = readStoreConfig();
  const d = cfg.discount != null ? cfg.discount : 50;
  console.log(`${SITE_NAME} customer discount: ${d}% (saved in ${STORE_CONFIG_FILE})`);
}

function readOrders() {
  return readOrdersList(DATA_DIR);
}
function writeOrders(list) {
  writeOrdersList(DATA_DIR, list);
}
function persistPendingCheckoutOrder(pending, overrides = {}) {
  if (!pending) return;
  upsertOrder(DATA_DIR, buildOrderFromPending(pending, overrides));
}
function persistQueuedCryptoOrder(pending, jobId) {
  if (!pending || !jobId) return;
  const meta = pending.meta && typeof pending.meta === "object" ? pending.meta : {};
  const paid =
    meta.customer_total && String(meta.customer_total).replace(/[^0-9.]/g, "")
      ? String(meta.customer_total)
      : pending.price_amount != null
        ? moneyUsd(Number(pending.price_amount))
        : "";
  persistPendingCheckoutOrder(pending, {
    status: "placed",
    job_id: jobId,
    customer_total: paid,
    crypto_amount_usd: pending.price_amount ?? null,
    crypto_payment_status: pending.payment_status || "finished",
  });
}
function readStoreConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(STORE_CONFIG_FILE, "utf8"));
    c.payments = mergePayments(c.payments);
    c.cvs = mergeCvsConfig(c.cvs);
    c.chevron = mergeChevronConfig(c.chevron);
    c.cfa = mergeCfaConfig(c.cfa);
    return c;
  } catch {
    return {
      payments: defaultPayments(),
      cvs: mergeCvsConfig({}),
      chevron: mergeChevronConfig({}),
      cfa: mergeCfaConfig({}),
    };
  }
}
function writeStoreConfig(patch) {
  const cur = readStoreConfig();
  const body = patch && typeof patch === "object" ? { ...patch } : {};
  if (body.customer_accounts) {
    body.customer_accounts = safeCustomerAccountsPatch(cur.customer_accounts, body.customer_accounts);
  }
  const next = { ...cur, ...body };
  if (patch?.payments) next.payments = mergePayments({ ...cur.payments, ...patch.payments });
  if (patch?.cvs) {
    const prev = mergeCvsConfig(cur.cvs);
    const incoming = normalizeCvsPurchasePatch(patch.cvs) || prev;
    next.cvs = {
      markupPercent: incoming.markupPercent,
      prices: patch.cvs.replacePrices
        ? { ...incoming.prices }
        : { ...prev.prices, ...incoming.prices },
    };
  } else if (cur.cvs) next.cvs = mergeCvsConfig(cur.cvs);
  if (patch?.chevron) {
    const prev = mergeChevronConfig(cur.chevron);
    const incoming = normalizeChevronPurchasePatch(patch.chevron) || prev;
    next.chevron = {
      markupPercent: incoming.markupPercent,
      prices: patch.chevron.replacePrices
        ? { ...incoming.prices }
        : { ...prev.prices, ...incoming.prices },
    };
  } else if (cur.chevron) next.chevron = mergeChevronConfig(cur.chevron);
  if (patch?.cfa) {
    const prev = mergeCfaConfig(cur.cfa);
    const incoming = normalizeCfaPurchasePatch(patch.cfa) || prev;
    next.cfa = {
      markupPercent: incoming.markupPercent,
      prices: patch.cfa.replacePrices ? { ...incoming.prices } : { ...prev.prices, ...incoming.prices },
    };
  } else if (cur.cfa) next.cfa = mergeCfaConfig(cur.cfa);
  if (patch?.discount != null || patch?.cvs || patch?.chevron || patch?.cfa)
    next.config_updated_at = new Date().toISOString();
  else if (body.discount == null && cur.discount != null) next.discount = cur.discount;
  if (!body.customer_accounts && cur.customer_accounts) next.customer_accounts = cur.customer_accounts;
  delete next.key;
  backupFileIfExists(STORE_CONFIG_FILE);
  const tmp = STORE_CONFIG_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, STORE_CONFIG_FILE);
}

function syncUsersToStoreConfig() {
  try {
    const users = exportUsersForConfig(DATA_DIR);
    const cur = readStoreConfig();
    const curLen = Array.isArray(cur.customer_accounts) ? cur.customer_accounts.length : 0;
    if (!users.length && curLen > 0) {
      console.warn(
        "syncUsersToStoreConfig: keeping",
        curLen,
        "mirrored account(s) — users.json is empty (check disk path / recovery)"
      );
      return;
    }
    writeStoreConfig({ customer_accounts: users });
  } catch (e) {
    console.warn("syncUsersToStoreConfig:", e.message);
  }
}

setUsersChangedHook(() => syncUsersToStoreConfig());

function woolixSummary() {
  return summarizeWoolixFromOrders(readOrders(), readWoolixSnapshot(DATA_DIR));
}

function cvsSupplyCostForPurchase(order, row, qty) {
  const per = cvsCreditsPerCoupon(row) || cvsCreditsPerCoupon(order);
  let credits = woolixCreditsFromObject(order);
  if (credits == null || credits <= 0) credits = per * qty;
  else if (qty > 1 && credits < per * qty) credits = per * qty;
  const rate = woolixCreditUsdRate();
  return { creditsUsed: credits, woolixCost: roundPrice(credits * rate) };
}

function getCvsPurchaseCtx() {
  return cvsPurchaseCtx({
    placeWoolixOrder: (offer, qty, idem) =>
      placeRewardsWoolixOrder(API_BASE, API_KEY, "cvs", offer, qty, idem),
    fetchOffersUpstream: () => fetchRewardsOffersUpstream(API_BASE, API_KEY, "cvs"),
    findOfferRow: (data, offer) =>
      (data.offers || []).find((o) => Number(o.offer) === Number(offer)),
    cvsSupplyCost: cvsSupplyCostForPurchase,
    woolixOrderId: woolixCvsOrderId,
    extractCoupons: extractCvsCoupons,
    waitForCouponsFromWoolix: (id, opts) => waitForRewardsCouponsFromWoolix("cvs", id, opts),
    roundPrice,
  });
}

function getChevronPurchaseCtx() {
  return cvsPurchaseCtx({
    placeWoolixOrder: (offer, qty, idem) =>
      placeRewardsWoolixOrder(API_BASE, API_KEY, "chevron", offer, qty, idem),
    fetchOffersUpstream: () => fetchRewardsOffersUpstream(API_BASE, API_KEY, "chevron"),
    findOfferRow: (data, offer) =>
      (data.offers || []).find((o) => String(o.offer) === String(offer)),
    validateOfferRef: (ref) => {
      if (String(ref).toLowerCase() !== CHEVRON_OFFER_CODE) {
        throw new Error("Invalid Chevron & Texaco offer.");
      }
    },
    cvsSupplyCost: cvsSupplyCostForPurchase,
    woolixOrderId: woolixCvsOrderId,
    extractCoupons: extractCvsCoupons,
    waitForCouponsFromWoolix: (id, opts) =>
      waitForRewardsCouponsFromWoolix("chevron", id, opts),
    roundPrice,
  });
}

function creditsRemainingFromWoolixBody(body) {
  const rem = body?.credit_remaining ?? body?.credits_remaining;
  return rem == null || rem === "" ? null : rem;
}

async function pollWoolixCreditsLive() {
  if (!API_KEY) return { ok: false, error: "FOODRUN_API_KEY is not set on the server." };
  const orders = readOrders().filter((o) => o.job_id || o.woolix_cvs_order_id);
  const newestRewards = orders
    .filter((o) => {
      const seg = rewardsSegmentForOrder(o);
      return seg === "cvs" || seg === "chevron";
    })
    .reduce(
      (a, b) => (!a || (b.logged_at && (!a.logged_at || b.logged_at > a.logged_at)) ? b : a),
      null,
    );
  if (newestRewards) {
    const rewardsId = String(newestRewards.woolix_cvs_order_id || newestRewards.job_id || "");
    const segment = rewardsSegmentForOrder(newestRewards);
    try {
      const woolix = await fetchRewardsWoolixOrderById(API_BASE, API_KEY, segment, rewardsId);
      if (woolix.ok) {
        const rem = creditsRemainingFromWoolixBody(woolix.data);
        if (rem != null) {
          writeWoolixSnapshot(DATA_DIR, {
            credits_remaining: rem,
            job_id: rewardsId,
            source: `rewards_poll_${segment}`,
          });
          return { ok: true, credits_remaining: rem, job_id: rewardsId, source: segment };
        }
      }
    } catch {
      /* fall through */
    }
  }
  const foodJobs = orders.filter((o) => o.job_id);
  if (!foodJobs.length) {
    return {
      ok: false,
      error: "No Woolix jobs logged yet — complete one rewards or food order first.",
    };
  }
  const newest = foodJobs.reduce((a, b) =>
    !a || (b.logged_at && (!a.logged_at || b.logged_at > a.logged_at)) ? b : a,
  );
  const jobId = String(newest.job_id);
  try {
    const upstream = await fetch(`${API_BASE}/food/api/v1/orders/${encodeURIComponent(jobId)}`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${API_KEY}` },
      signal: AbortSignal.timeout(8_000),
    });
    const body = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return { ok: false, error: body.error || body.message || `Woolix HTTP ${upstream.status}` };
    }
    const rem = creditsRemainingFromWoolixBody(body);
    if (rem == null) {
      return { ok: false, error: "Woolix did not return credit_remaining for that job." };
    }
    writeWoolixSnapshot(DATA_DIR, { credits_remaining: rem, job_id: jobId, source: "live_poll" });
    return { ok: true, credits_remaining: rem, job_id: jobId };
  } catch (e) {
    return { ok: false, error: e.message || "Could not reach Woolix." };
  }
}

bootStoreConfig();

function bootCustomerData() {
  const recovered = recoverUsersFromAlternateDirs(DATA_DIR, { legacyDir: LEGACY_DATA_DIR });
  if (recovered.imported) {
    console.log(`Users import: ${recovered.imported} from ${recovered.from}`);
    clearUsersCache();
  }
  restoreUsersFromBackup(DATA_DIR);
  clearUsersCache();
  const cfg = readStoreConfig();
  const rec = reconcileUsersWithConfig(DATA_DIR, cfg.customer_accounts);
  if (rec.restored || rec.merged) {
    console.log(`Users recovered: ${rec.restored} restored, ${rec.merged} merged from store-config`);
  }
  syncUsersToStoreConfig();
  const nUsers = listUsers(DATA_DIR, { limit: 10_000 }).length;
  const nOrders = readOrders().length;
  console.log(`${SITE_NAME} data ready: ${nUsers} customer account(s), ${nOrders} order log row(s)`);
  try {
    const pruned = runFullCryptoCleanup(DATA_DIR);
    const nOpen = pruned.open.pending_removed + pruned.open.orders_removed;
    const nStale = pruned.stale.pending_removed + pruned.stale.orders_removed;
    if (nOpen || nStale) {
      console.log(
        `${SITE_NAME} crypto cleanup: ${pruned.open.pending_removed} open pending, ${pruned.open.orders_removed} open order row(s); ${pruned.stale.pending_removed + pruned.stale.orders_removed} older than ${pruned.stale.ttl_hours}h`
      );
    }
  } catch (e) {
    console.warn("stale crypto cleanup:", e.message);
  }
}
bootCustomerData();

function requestOrigin(req) {
  if (PUBLIC_ORIGIN) return PUBLIC_ORIGIN;
  const proto = req.headers["x-forwarded-proto"] || req.protocol || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host || "";
  if (host) return `${proto}://${host}`.replace(/\/$/, "");
  return `http://localhost:${PORT}`;
}

function publicPayments(cfg) {
  const p = mergePayments(cfg?.payments);
  const crypto = { ...p.crypto };
  crypto.nowpaymentsReady = nowpaymentsConfigured();
  if (crypto.mode === "nowpayments") delete crypto.address;
  return { balance: p.balance, crypto };
}

function httpsRequest(req) {
  if (req.secure) return true;
  const proto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  return proto === "https";
}

function sessionUser(req) {
  const cookies = parseCookies(req);
  const tok = verifySessionToken(cookies.fr_session);
  if (!tok) return null;
  const u = findUserById(DATA_DIR, tok.userId);
  return u ? publicUser(u) : null;
}

function requireSessionUser(req, res) {
  const u = sessionUser(req);
  if (!u) {
    res.status(401).json({ error: "Sign in to continue." });
    return null;
  }
  return u;
}

async function placeWoolixOrder(payload) {
  if (!API_KEY) throw new Error("FOODRUN_API_KEY is not set on the server.");
  const body = normalizeWoolixOrderPayload(payload);
  assertWoolixPayloadOrderable(body);
  const upstream = await fetch(`${API_BASE}/food/api/v1/orders`, {
    method: "POST",
    headers: { Accept: "application/json", Authorization: `Bearer ${API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await upstream.json().catch(() => ({}));
  if (!upstream.ok) throw new Error(data.error || data.message || "Woolix order failed");
  if (!data.job_id) throw new Error("Woolix did not return a job id");
  return data;
}

function adminOk(req) {
  const h = req.headers["x-admin-password"] || req.headers.authorization?.replace(/^Bearer\s+/i, "") || "";
  return h === ADMIN_PASS;
}

function orderReferencesJobId(order, jobId) {
  const jid = String(jobId || "").trim();
  if (!order || !jid) return false;
  if (String(order.job_id) === jid) return true;
  if (Array.isArray(order.job_ids) && order.job_ids.some((id) => String(id) === jid)) return true;
  if (Array.isArray(order.cvs_coupons) && order.cvs_coupons.some((c) => String(c?.job_id) === jid))
    return true;
  return false;
}

function findLoggedOrder(jobId) {
  const jid = String(jobId || "").trim();
  if (!jid) return null;
  return readOrders().find((o) => orderReferencesJobId(o, jid)) || null;
}

function findOrderForAdminPoll(jobId) {
  const jid = String(jobId || "").trim();
  if (!jid) return null;
  return (
    readOrders().find(
      (o) =>
        String(o.job_id) === jid ||
        String(o.id) === jid ||
        String(o.woolix_cvs_order_id || "") === jid,
    ) ||
    findLoggedOrder(jid) ||
    null
  );
}

const ADMIN_REWARDS_PURCHASE_QUICK_MS = 10_000;

function completeAdminRewardsShopPurchase(localId, bought) {
  const { order, woolixOrderId, coupons, st, woolixCost, creditsUsed, creditsRemaining, patch } =
    bought;
  upsertOrder(DATA_DIR, {
    id: localId,
    job_id: localId,
    woolix_cvs_order_id: woolixOrderId,
    logged_at: patch?.logged_at,
    status: st === "partial" ? "queued" : "confirmed",
    ...patch,
    cvs_coupons: coupons,
    customer_total: woolixCost > 0 ? moneyUsd(woolixCost) : patch?.customer_total ?? null,
    woolix_cost_usd: woolixCost > 0 ? woolixCost : null,
    api_subtotal: woolixCost > 0 ? moneyUsd(woolixCost) : null,
    credits_used: creditsUsed,
    credits_remaining: creditsRemaining,
    error: "",
    items_summary:
      patch?.items_summary || order.label || patch?.cvs_label || `Rewards purchase`,
  });
}

function adminRewardsPurchaseJson(localId, bought) {
  return {
    ok: true,
    status: "complete",
    order_id: bought.woolixOrderId,
    local_order_id: localId,
    coupons: bought.coupons || [],
    pending_coupons: !(bought.coupons || []).length,
    woolix_cost_usd: bought.woolixCost,
    credits_used: bought.creditsUsed,
    credits_remaining: bought.creditsRemaining,
  };
}

/** Fast path: keep HTTP open ~10s (instant when Woolix is quick). Slow path: poll. */
async function handleAdminRewardsShopPurchase(res, localId, processingPatch, runPurchase) {
  upsertOrder(DATA_DIR, {
    ...processingPatch,
    id: localId,
    job_id: localId,
    status: "processing",
  });

  let purchasePromise;
  try {
    purchasePromise = runPurchase();
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message || "Purchase failed" });
    return;
  }

  const slowTimer = setTimeout(() => {
    if (res.headersSent) return;
    res.json({
      ok: true,
      status: "processing",
      poll: true,
      order_id: localId,
      coupons: [],
    });
  }, ADMIN_REWARDS_PURCHASE_QUICK_MS);

  try {
    const bought = await purchasePromise;
    clearTimeout(slowTimer);
    completeAdminRewardsShopPurchase(localId, bought);
    void pollWoolixCreditsLive().catch(() => {});
    if (!res.headersSent) {
      res.json(adminRewardsPurchaseJson(localId, bought));
    }
  } catch (e) {
    clearTimeout(slowTimer);
    console.error("admin shop purchase failed", localId, e.message);
    upsertOrder(DATA_DIR, {
      id: localId,
      job_id: localId,
      status: "failed",
      error: e.message || "Purchase failed",
    });
    if (!res.headersSent) {
      const code = e.status || 502;
      res.status(code).json({ error: e.message || "Purchase failed", code: e.code || null });
    }
  }
}

/** Woolix CFA order id to stream for /qrcode.png (may differ from AioGrub batch job_id). */
function cfaWoolixQrOrderId(order, requestedId) {
  const req = String(requestedId || "").trim();
  if (!order) return req;
  if (Array.isArray(order.job_ids) && order.job_ids.some((id) => String(id) === req)) return req;
  const couponHit = (order.cvs_coupons || []).find((c) => String(c?.job_id) === req);
  if (couponHit?.job_id) return String(couponHit.job_id);
  if (String(order.job_id) === req && order.job_ids?.[0]) return String(order.job_ids[0]);
  if (order.job_ids?.[0]) return String(order.job_ids[0]);
  return req;
}

function isCvsLoggedOrder(order) {
  if (!order) return false;
  if (order.brand === "cvs" || order.brand === "chevron" || order.brand === "cfa") return true;
  const bn = String(order.brand_name || "").toLowerCase();
  if (bn === "cvs" || bn.includes("chevron") || bn.includes("texaco") || bn.includes("chick-fil-a"))
    return true;
  if (Array.isArray(order.cvs_coupons) && order.cvs_coupons.length) return true;
  if (order.cfa_receipt && typeof order.cfa_receipt === "object") return true;
  const sum = String(order.items_summary || "").toLowerCase();
  if (
    sum.includes("cvs") ||
    sum.includes("chevron") ||
    sum.includes("texaco") ||
    sum.includes("chick-fil-a")
  )
    return true;
  return false;
}

function isCfaLoggedOrder(order) {
  if (!order) return false;
  if (order.brand === "cfa") return true;
  return rewardsSegmentForOrder(order) === "cfa";
}

function rewardsSegmentForOrder(order) {
  if (order?.brand === "chevron") return "chevron";
  if (order?.brand === "cfa") return "cfa";
  const sum = String(order?.items_summary || order?.brand_name || "").toLowerCase();
  if (sum.includes("chevron") || sum.includes("texaco")) return "chevron";
  if (sum.includes("chick-fil-a")) return "cfa";
  return "cvs";
}

async function fetchCvsWoolixOrderById(orderId) {
  return fetchRewardsWoolixOrderById(API_BASE, API_KEY, "cvs", orderId);
}

async function enrichCvsLoggedOrder(order) {
  if (!order || !isCvsLoggedOrder(order)) return order;
  if (order.brand === "cfa") return enrichCfaLoggedOrder(order);
  if (Array.isArray(order.cvs_coupons) && order.cvs_coupons.length) return order;
  const oid = String(order.woolix_cvs_order_id || order.job_id || "").trim();
  if (!oid) return order;
  const segment = rewardsSegmentForOrder(order);
  if (segment === "cfa") return enrichCfaLoggedOrder(order);
  const { coupons, woolixOrder } = await waitForRewardsCouponsFromWoolix(segment, oid, {
    maxMs: 12_000,
    intervalMs: 1500,
  });
  if (!coupons.length) return order;
  const next = {
    ...order,
    cvs_coupons: coupons,
    woolix_cvs_order_id: woolixCvsOrderId(woolixOrder) || oid,
    cvs_label: woolixOrder?.label || order.cvs_label,
    job_id: woolixCvsOrderId(woolixOrder) || order.job_id,
  };
  upsertOrder(DATA_DIR, next);
  return next;
}

async function enrichCfaLoggedOrder(order) {
  if (!order || order.brand !== "cfa") return order;
  if (String(order.status || "").toLowerCase() === "processing") return order;
  if (order.cfa_receipt && order.cfa_receipt.email) return order;
  const oid = String(order.job_id || "").trim();
  if (!oid) return order;
  const { woolixOrder } = await waitForCfaWoolixOrder(oid, { maxMs: 12_000, intervalMs: 1500 });
  const receipt = woolixOrder?.receipt;
  if (!receipt || typeof receipt !== "object") return order;
  const deliverable = cfaDeliverableFromReceipt(receipt, {
    job_id: oid,
    reward_name: order.cfa_reward_name,
    expires_on: order.cfa_expires_on,
    store_name: order.store_name,
  });
  const next = {
    ...order,
    status: String(woolixOrder?.status || order.status || "").toLowerCase() || order.status,
    cfa_receipt: receipt,
    cvs_coupons: [deliverable],
    cvs_label: order.cvs_label || order.items_summary,
  };
  upsertOrder(DATA_DIR, next);
  return next;
}

async function waitForCfaWoolixOrder(orderId, opts = {}) {
  const maxMs = opts.maxMs ?? 120_000;
  const intervalMs = opts.intervalMs ?? 2000;
  const started = Date.now();
  let lastOrder = null;
  while (Date.now() - started < maxMs) {
    const woolix = await fetchCfaWoolixOrder(API_BASE, API_KEY, orderId);
    if (woolix.ok && woolix.data) {
      lastOrder = woolix.data;
      const st = String(woolix.data.status || "").toLowerCase();
      const receipt = woolix.data.receipt;
      if (st === "confirmed" && receipt && typeof receipt === "object") {
        return { woolixOrder: woolix.data, receipt };
      }
      if (st === "failed") {
        throw new Error(woolix.data.error || woolix.data.message || "Chick-fil-A order failed");
      }
      if (st === "dry_run") {
        return { woolixOrder: woolix.data, receipt: receipt || null };
      }
    }
    await sleepMs(intervalMs);
  }
  return { woolixOrder: lastOrder, receipt: lastOrder?.receipt || null };
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Woolix rewards buy can take a few seconds; coupons may arrive after status delivered. */
async function waitForRewardsCouponsFromWoolix(segment, orderId, opts = {}) {
  const maxMs = opts.maxMs ?? 90_000;
  const intervalMs = opts.intervalMs ?? 2000;
  const started = Date.now();
  let lastOrder = null;
  while (Date.now() - started < maxMs) {
    const woolix = await fetchRewardsWoolixOrderById(API_BASE, API_KEY, segment, orderId);
    if (woolix.ok && woolix.data) {
      lastOrder = woolix.data;
      const coupons = extractCvsCoupons(woolix.data);
      const st = String(woolix.data.status || "").toLowerCase();
      if (coupons.length) return { coupons, woolixOrder: woolix.data };
      if (st === "failed") {
        throw new Error(woolix.data.error || woolix.data.message || "Rewards purchase failed");
      }
    }
    await sleepMs(intervalMs);
  }
  return { coupons: [], woolixOrder: lastOrder };
}

async function waitForCvsCouponsFromWoolix(orderId, opts = {}) {
  return waitForRewardsCouponsFromWoolix("cvs", orderId, opts);
}

function cvsOrderStatusPayload(jobId, order, { admin = false } = {}) {
  const coupons = Array.isArray(order?.cvs_coupons) ? order.cvs_coupons : [];
  const chevron = order?.brand === "chevron" || rewardsSegmentForOrder(order) === "chevron";
  const cfa = order?.brand === "cfa" || rewardsSegmentForOrder(order) === "cfa";
  return {
    ok: true,
    job_id: jobId,
    status: order?.status || "confirmed",
    receipt_ready: cfa && order?.cfa_receipt?.qr_code ? true : false,
    cvs: !chevron && !cfa,
    chevron,
    cfa,
    rewards: true,
    cfa_receipt: order?.cfa_receipt || null,
    cvs_coupons: coupons,
    order: admin ? order : publicLoggedOrder(order),
  };
}

function respondFoodOrderStatus(res, req, { jobId, woolix, order, status, woolix_live, woolix_live_status, woolix_error }) {
  if (adminOk(req)) {
    const body = woolix?.data;
    const errNote =
      body?.error != null && String(body.error).trim() !== "" ? String(body.error).trim() : woolix_error || "";
    res.json({
      ok: true,
      job_id: jobId,
      status,
      receipt_ready: status === "confirmed",
      woolix: woolix.data,
      order,
      woolix_live: woolix_live !== false,
      woolix_live_status: woolix_live_status || status,
      ...(errNote ? { woolix_note: errNote } : {}),
    });
    return;
  }
  res.json(
    foodOrderStatusForCustomer({
      jobId,
      status,
      order,
      woolixBody: woolix.data,
    }),
  );
}

function orderOwnedByUser(order, user) {
  if (!order || !user) return false;
  if (order.user_id && order.user_id === user.id) return true;
  const em = String(user.email || "").toLowerCase();
  return Boolean(em && String(order.user_email || "").toLowerCase() === em);
}

function canAccessOrderJob(req, res, jobId) {
  if (adminOk(req)) return { ok: true, admin: true, order: findLoggedOrder(jobId) };
  const user = sessionUser(req);
  if (user) {
    const order = findLoggedOrder(jobId);
    if (order && orderOwnedByUser(order, user)) return { ok: true, user, order };
    res.status(403).json({ error: "Not your order." });
    return { ok: false };
  }
  const order = findLoggedOrder(jobId);
  const pending = findPendingByJobId(DATA_DIR, jobId);
  if (order || pending) return { ok: true, guest: true, order: order || null };
  res.status(404).json({ error: "Order not found. Use Track order with your job ID." });
  return { ok: false };
}

async function fetchCvsOffersUpstream() {
  return fetchRewardsOffersUpstream(API_BASE, API_KEY, "cvs");
}

function cvsListCreditUsd(woolixData, offerRow) {
  const fromList = Number(woolixData?.credit_usd);
  if (Number.isFinite(fromList) && fromList > 0) return fromList;
  const fromRow = Number(offerRow?.credit_usd);
  if (Number.isFinite(fromRow) && fromRow > 0) return fromRow;
  return woolixCreditUsdRate();
}

async function fetchChevronOffersUpstream() {
  return fetchRewardsOffersUpstream(API_BASE, API_KEY, "chevron");
}

function mapChevronOffersForStore(woolixOffers, chevronCfg) {
  return (woolixOffers || []).map((o) => {
    const price = customerPriceForChevronOffer(o, chevronCfg);
    const avail = o.available != null ? Number(o.available) : null;
    const row = {
      offer: String(o.offer ?? CHEVRON_OFFER_CODE),
      label: o.label || "Chevron & Texaco Rewards account",
      price,
      available: avail,
      max_qty: o.max_qty != null ? Number(o.max_qty) : 20,
      sold_out: false,
    };
    row.sold_out = isCvsOfferSoldOut(row);
    return row;
  });
}

function rewardsFulfillDeps(pending) {
  const meta = pending?.meta && typeof pending.meta === "object" ? pending.meta : {};
  return {
    getCvsPurchaseCtx,
    getChevronPurchaseCtx,
    fetchCfaCatalogUpstream,
    placeCfaWoolixOrder: (body, idem) => placeCfaWoolixOrder(API_BASE, API_KEY, body, idem),
    waitForCfaWoolixOrder,
    cfaWholesaleUsd,
    creditUsd: woolixCreditUsdRate(),
    mergeCfaConfig,
    mergeChevronConfig,
    mergeCvsConfig,
    readStoreConfig,
    customerPriceForChevronOffer,
    customerPriceForOffer,
    fetchChevronOffersUpstream,
    fetchCvsOffersUpstream,
    cvsListCreditUsd,
    roundPrice,
    userId: pending?.user_id || meta.user_id || "",
    userEmail: pending?.user_email || meta.user_email || "",
  };
}

async function placeOrderForPending(pending) {
  if (pending?.rewards_payload && typeof pending.rewards_payload === "object") {
    const result = await fulfillRewardsCryptoPurchase(pending.rewards_payload, rewardsFulfillDeps(pending));
    const row = result.rewards_order;
    if (row) {
      const meta = pending.meta && typeof pending.meta === "object" ? pending.meta : {};
      upsertOrder(DATA_DIR, {
        ...row,
        customer_total: meta.customer_total || moneyUsd(Number(pending.price_amount) || 0),
        crypto_checkout_id: pending.id,
        crypto_amount_usd: pending.price_amount ?? null,
        crypto_payment_status: pending.payment_status || "",
        ...cryptoRefundSnapshot(pending),
      });
    }
    return {
      job_id: result.job_id,
      coupons: result.coupons,
      job_ids: result.job_ids,
      rewards_kind: pending.rewards_payload.kind,
    };
  }
  const data = await placeWoolixOrder(pending.woolix_payload);
  return { job_id: data.job_id };
}

async function fetchCfaCatalogUpstream() {
  return fetchCfaRewards(API_BASE, API_KEY);
}

async function fetchWoolixOrder(jobId) {
  if (!API_KEY) return { ok: false, error: "FOODRUN_API_KEY is not set on the server." };
  try {
    const upstream = await fetch(`${API_BASE}/food/api/v1/orders/${encodeURIComponent(jobId)}`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${API_KEY}` },
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return {
        ok: false,
        status: upstream.status,
        error: data.error || data.message || `Woolix HTTP ${upstream.status}`,
        data,
      };
    }
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e.message || "Could not reach Woolix." };
  }
}

function syncLoggedOrderFromWoolix(jobId, woolixBody) {
  const logged = findLoggedOrder(jobId);
  if (!logged || !woolixBody) return logged;
  const norm = normalizeWoolixStatus(woolixBody);
  let logStatus = logged.status;
  if (norm === "confirmed") logStatus = "confirmed";
  else if (norm === "failed" && logStatus !== "confirmed") logStatus = "failed";
  else if (norm === "placed" && logStatus !== "confirmed" && logStatus !== "failed") logStatus = "placed";
  else if (norm === "queued" && logStatus !== "confirmed" && logStatus !== "failed")
    logStatus = logged.job_id ? "placed" : "queued";
  const r = woolixBody.receipt || {};
  const items = Array.isArray(r.items) ? r.items.join(", ") : "";
  return upsertOrder(DATA_DIR, {
    ...logged,
    job_id: jobId,
    status: logStatus,
    order_ref: r.order_id || r.order_ref || logged.order_ref || "",
    customer_name: r.customer_name || logged.customer_name || "",
    total: r.total ?? logged.total,
    subtotal: r.subtotal ?? logged.subtotal,
    items_summary: items || logged.items_summary || "",
    tax: r.tax ?? logged.tax,
    credits_used: woolixCreditsFromBody(woolixBody) ?? logged.credits_used,
    credits_remaining: woolixBody.credit_remaining ?? woolixBody.credits_remaining ?? logged.credits_remaining,
    api_subtotal:
      r.subtotal != null && r.subtotal !== ""
        ? String(r.subtotal)
        : woolixBody.subtotal != null
          ? String(woolixBody.subtotal)
          : logged.api_subtotal,
    error:
      norm === "failed"
        ? String(woolixBody.error || woolixBody.message || logged.error || "failed")
        : logged.error || "",
    receipt_url: r.receipt_url || woolixBody.receipt_url || logged.receipt_url || "",
    logged_at: new Date().toISOString(),
  });
}

async function streamWoolixReceiptPng(jobId, brandSlug, res) {
  const urls = [];
  const slug = String(brandSlug || "").trim().toLowerCase();
  if (slug) urls.push(`${API_BASE}/${encodeURIComponent(slug)}/api/v1/orders/${encodeURIComponent(jobId)}/receipt.png`);
  urls.push(`${API_BASE}/food/api/v1/orders/${encodeURIComponent(jobId)}/receipt.png`);
  for (const url of urls) {
    try {
      const img = await fetch(url, {
        headers: { Authorization: `Bearer ${API_KEY}`, Accept: "image/*" },
      });
      const ct = String(img.headers.get("content-type") || "");
      if (!img.ok || !ct.includes("image")) continue;
      const buf = Buffer.from(await img.arrayBuffer());
      res.setHeader("Content-Type", ct || "image/png");
      res.setHeader("Cache-Control", "private, max-age=120");
      res.send(buf);
      return true;
    } catch {
      /* try next URL */
    }
  }
  return false;
}

const app = express();
app.use(express.json({ limit: "256kb" }));

/* ——— Woolix proxy (customers never see API key) ——— */
app.use("/api/proxy", async (req, res) => {
  if (!API_KEY) {
    res.status(503).json({ error: "FOODRUN_API_KEY is not set on the server." });
    return;
  }
  const sub = req.url.startsWith("/") ? req.url : "/" + req.url;
  const pathOnly = sub.split("?")[0];
  if (req.method === "POST" && /\/food\/api\/v1\/orders\/?$/i.test(pathOnly)) {
    const brand = woolixPayloadBrand(req.body);
    if (brand && isWoolixOfflineSlug(brand)) {
      res.status(503).json({ error: FOOD_BRAND_OFFLINE_MESSAGE, code: "BRAND_OFFLINE" });
      return;
    }
  } else {
    const proxyBrand = proxyPathBrandSlug(sub);
    if (proxyBrand && proxyBrand !== "food" && isWoolixOfflineSlug(proxyBrand)) {
      res.status(503).json({ error: FOOD_BRAND_OFFLINE_MESSAGE, code: "BRAND_OFFLINE" });
      return;
    }
  }
  const url = API_BASE + sub;
  const headers = { Accept: "application/json", Authorization: `Bearer ${API_KEY}` };
  if (req.headers["content-type"]) headers["Content-Type"] = req.headers["content-type"];
  try {
    const upstream = await fetch(url, {
      method: req.method,
      headers,
      body: req.method !== "GET" && req.method !== "HEAD" ? JSON.stringify(req.body ?? {}) : undefined,
    });
    const ct = upstream.headers.get("content-type") || "";
    res.status(upstream.status);
    if (ct.includes("application/json")) {
      let data = await upstream.json();
      if (/\/api\/v1\/menu\b/i.test(sub) && data && Array.isArray(data.items)) {
        data = normalizeMenuPayload(data);
      }
      res.json(data);
    }
    else {
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (ct) res.setHeader("Content-Type", ct);
      res.send(buf);
    }
  } catch (e) {
    res.status(502).json({ error: e.message || "Proxy error" });
  }
});

/* ——— Public store config (no secrets) ——— */
app.get("/api/store-config", (_req, res) => {
  const c = readStoreConfig();
  res.json({
    discount: c.discount ?? 50,
    overrides: c.overrides || {},
    brands: c.brands || [],
    payments: publicPayments(c),
    useProxy: !!API_KEY,
  });
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    proxy: !!API_KEY,
    nowpayments: nowpaymentsConfigured(),
    persistence: persistenceStatus(DATA_DIR),
  });
});

app.get("/api/bootstrap", (_req, res) => {
  const c = readStoreConfig();
  res.setHeader("Cache-Control", "public, max-age=60");
  res.json({
    ok: true,
    proxy: !!API_KEY,
    nowpayments: nowpaymentsConfigured(),
    config: {
      discount: c.discount ?? 50,
      overrides: c.overrides || {},
      brands: c.brands || [],
      payments: publicPayments(c),
      useProxy: !!API_KEY,
    },
    brands: brandsForStorefront(c.brands || []),
  });
});

/* ——— Customer accounts ——— */
app.post("/api/auth/register", (req, res) => {
  const body = req.body || {};
  try {
    const login = String(body.login || body.email || body.username || "").trim();
    const row = createUser(DATA_DIR, {
      login,
      email: body.email,
      username: body.username,
      password: body.password,
      name: body.name,
    });
    syncUsersToStoreConfig();
    const token = signSessionToken(row.id);
    res.setHeader("Set-Cookie", sessionCookieHeader(token, httpsRequest(req)));
    res.json({ ok: true, user: publicUser(row) });
  } catch (e) {
    res.status(400).json({ error: e.message || "Could not register" });
  }
});

app.post("/api/auth/login", (req, res) => {
  const body = req.body || {};
  try {
    const login = String(body.login || body.email || body.username || "").trim();
    const row = authenticateUser(DATA_DIR, login, body.password);
    const token = signSessionToken(row.id);
    res.setHeader("Set-Cookie", sessionCookieHeader(token, httpsRequest(req)));
    res.json({ ok: true, user: publicUser(row) });
  } catch (e) {
    res.status(401).json({ error: e.message || "Login failed" });
  }
});

app.post("/api/auth/logout", (req, res) => {
  res.setHeader("Set-Cookie", clearSessionCookieHeader(httpsRequest(req)));
  res.json({ ok: true });
});

app.get("/api/auth/me", (req, res) => {
  const cookies = parseCookies(req);
  const tok = verifySessionToken(cookies.fr_session);
  if (!tok) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  const row = findUserById(DATA_DIR, tok.userId);
  if (!row) {
    res.setHeader("Set-Cookie", clearSessionCookieHeader(httpsRequest(req)));
    res.status(401).json({ error: "Session expired — sign in again." });
    return;
  }
  const fresh = signSessionToken(row.id);
  res.setHeader("Set-Cookie", sessionCookieHeader(fresh, httpsRequest(req)));
  res.json({ user: publicUser(row) });
});

app.get("/api/zip/:zip", async (req, res) => {
  const zip = String(req.params.zip || "").trim();
  if (!API_KEY) {
    res.status(503).json({ error: "FOODRUN_API_KEY is not set on the server." });
    return;
  }
  try {
    const c = readStoreConfig();
    const slugs = getMergedBrands(c.brands || [])
      .filter((b) => !isWoolixOfflineSlug(b.slug))
      .map((b) => b.slug);
    const result = await getZipAvailability({
      zip,
      apiBase: API_BASE,
      apiKey: API_KEY,
      dataDir: DATA_DIR,
      slugs,
    });
    res.setHeader("Cache-Control", "private, max-age=120");
    res.json(result);
  } catch (e) {
    res.status(e.message === "Invalid ZIP" ? 400 : 502).json({ error: e.message || "ZIP lookup failed" });
  }
});

/* ——— NOWPayments crypto checkout ——— */
app.post("/api/payments/nowpayments/checkout", async (req, res) => {
  const cfg = readStoreConfig();
  const cryptoCfg = mergePayments(cfg.payments).crypto;
  if (cryptoCfg.enabled === false || cryptoCfg.mode !== "nowpayments") {
    res.status(400).json({ error: "Crypto payments via NOWPayments are not enabled." });
    return;
  }
  if (!nowpaymentsConfigured()) {
    res.status(503).json({ error: "NOWPayments API key is not configured on the server." });
    return;
  }
  const body = req.body || {};
  const priceAmount = Number(body.price_amount);
  const woolixPayload = normalizeWoolixOrderPayload(body.woolix_payload);
  if (!woolixPayload || typeof woolixPayload !== "object") {
    res.status(400).json({ error: "woolix_payload required" });
    return;
  }
  try {
    assertWoolixPayloadOrderable(woolixPayload);
  } catch (e) {
    res.status(e.status || 503).json({ error: e.message, code: e.code || "BRAND_OFFLINE" });
    return;
  }
  const user = sessionUser(req);
  try {
    const result = await startNowpaymentsCheckout({
      dataDir: DATA_DIR,
      publicOrigin: requestOrigin(req),
      priceAmount,
      woolixPayload,
      meta: body.meta || {},
      payCurrency: body.pay_currency || cryptoCfg.payCurrency || "",
      userId: user?.id || "",
      userEmail: user?.email || String(body.meta?.user_email || "").trim(),
    });
    const pending = findPending(DATA_DIR, result.checkoutId);
    persistPendingCheckoutOrder(pending, { status: "awaiting_crypto", job_id: "" });
    res.json(result);
  } catch (e) {
    res.status(502).json({ error: e.message || "Could not create crypto invoice" });
  }
});

app.post("/api/rewards/quote", async (req, res) => {
  const body = req.body || {};
  const rewards_payload = body.rewards_payload || body;
  if (!rewards_payload?.kind) {
    res.status(400).json({ error: "rewards_payload.kind required" });
    return;
  }
  try {
    const quoted = await quoteRewardsCheckout(rewards_payload, rewardsFulfillDeps({}));
    res.json(quoted);
  } catch (e) {
    res.status(e.status || 502).json({ error: customerFacingMessage(e.message, "Could not price this order.") });
  }
});

app.post("/api/rewards/crypto/checkout", async (req, res) => {
  const cfg = readStoreConfig();
  const cryptoCfg = mergePayments(cfg.payments).crypto;
  if (cryptoCfg.enabled === false || cryptoCfg.mode !== "nowpayments") {
    res.status(400).json({ error: "Crypto payments are not enabled." });
    return;
  }
  if (!nowpaymentsConfigured()) {
    res.status(503).json({ error: "NOWPayments is not configured on the server." });
    return;
  }
  const body = req.body || {};
  const rewards_payload = body.rewards_payload;
  if (!rewards_payload?.kind) {
    res.status(400).json({ error: "rewards_payload required" });
    return;
  }
  const user = sessionUser(req);
  const guestEmail = String(body.customer_email || body.meta?.user_email || "").trim().toLowerCase();
  try {
    const quoted = await quoteRewardsCheckout(rewards_payload, rewardsFulfillDeps({}));
    const total = quoted.total;
    if (!Number.isFinite(total) || total < 0.5) {
      res.status(400).json({ error: "Invalid order total for crypto payment." });
      return;
    }
    const kind = String(rewards_payload.kind).toLowerCase();
    const brandName =
      kind === "cfa" ? "Chick-fil-A Rewards" : kind === "chevron" ? "Chevron & Texaco" : "CVS ExtraCare";
    const items_summary =
      body.meta?.items_summary ||
      (kind === "cfa"
        ? `${quoted.item_count || 1} Chick-fil-A reward item(s)`
        : kind === "chevron"
          ? "Chevron & Texaco Rewards"
          : `CVS coupon × ${quoted.qty || 1}`);
    const result = await startNowpaymentsCheckout({
      dataDir: DATA_DIR,
      publicOrigin: requestOrigin(req),
      priceAmount: total,
      woolixPayload: null,
      rewardsPayload: rewards_payload,
      meta: {
        rewards_kind: kind,
        brand: kind,
        brand_name: brandName,
        store_name: body.meta?.store_name || rewards_payload.store_name || "Rewards",
        customer_total: moneyUsd(total),
        items_summary,
        user_email: guestEmail || user?.email || "",
        user_id: user?.id || "",
      },
      payCurrency: body.pay_currency || cryptoCfg.payCurrency || "",
      userId: user?.id || "",
      userEmail: guestEmail || user?.email || "",
    });
    const pending = findPending(DATA_DIR, result.checkoutId);
    persistPendingCheckoutOrder(pending, { status: "awaiting_crypto", job_id: "" });
    res.json({ ...result, total, rewards_kind: kind, item_count: quoted.item_count, qty: quoted.qty });
  } catch (e) {
    res.status(e.status || 502).json({ error: customerFacingMessage(e.message, "Could not start crypto checkout.") });
  }
});

/** Public lookup so customer can recover refund IDs after refresh (job_id is unguessable). */
app.get("/api/payments/refund-info", (req, res) => {
  const jobId = String(req.query.job_id || "").trim();
  if (!jobId) {
    res.status(400).json({ error: "job_id required" });
    return;
  }
  const pending = findPendingByJobId(DATA_DIR, jobId);
  if (!pending) {
    res.status(404).json({ error: "No payment record for this order." });
    return;
  }
  const snap = cryptoRefundSnapshot(pending);
  const meta = pending.meta && typeof pending.meta === "object" ? pending.meta : {};
  res.json({
    job_id: pending.job_id || jobId,
    ...snap,
    customer_total: meta.customer_total || "",
    brand_name: meta.brand_name || meta.brand || "",
    store_name: meta.store_name || "",
    customer_name: meta.customer_name || "",
  });
});

/** Guest recovery: poll NOWPayments without placing (checkout id is the secret). */
app.post("/api/payments/nowpayments/status", async (req, res) => {
  const checkoutId = String(req.body?.checkout_id || "").trim();
  if (!checkoutId) {
    res.status(400).json({ error: "checkout_id required" });
    return;
  }
  try {
    const sync = await syncPendingPaymentFromProvider(DATA_DIR, checkoutId);
    const p = sync.pending;
    if (!p) {
      res.status(404).json({ error: "Checkout not found or expired." });
      return;
    }
    const paid = Boolean(sync.paid || sync.admin_payable || isPaidStatus(p.payment_status));
    const meta = p.meta && typeof p.meta === "object" ? p.meta : {};
    res.json({
      ok: true,
      checkout_id: checkoutId,
      payment_status: sync.remote_status || p.payment_status || "",
      paid,
      placed: Boolean(p.job_id),
      job_id: p.job_id || "",
      invoice_url: p.invoice_url || "",
      price_amount: p.price_amount,
      meta,
    });
  } catch (e) {
    res.status(502).json({ error: e.message || "Could not load payment status" });
  }
});

app.post("/api/payments/nowpayments/finalize", async (req, res) => {
  const checkoutId = String(req.body?.checkout_id || "").trim();
  if (!checkoutId) {
    res.status(400).json({ error: "checkout_id required" });
    return;
  }
  try {
    const result = await finalizeCheckout({
      dataDir: DATA_DIR,
      checkoutId,
      placeOrder: placeOrderForPending,
    });
    if (result.ok && result.job_id) {
      const pending = findPending(DATA_DIR, checkoutId);
      if (!pending?.rewards_payload) persistQueuedCryptoOrder(pending, result.job_id);
    }
    res.status(result.ok ? 200 : 202).json(result);
  } catch (e) {
    res.status(502).json({ error: e.message || "Finalize failed" });
  }
});

app.get("/api/payments/nowpayments/ipn", (_req, res) => {
  res.json({
    ok: true,
    method: "POST",
    hint: "NOWPayments sends payment webhooks here via POST, not GET.",
  });
});

app.post("/api/payments/nowpayments/ipn", async (req, res) => {
  const sig = req.headers["x-nowpayments-sig"];
  const body = req.body || {};
  const ipnSecret = process.env.NOWPAYMENTS_IPN_SECRET?.trim();
  if (ipnSecret) {
    if (!verifyIpnSignature(body, sig)) {
      res.status(401).json({ error: "Invalid signature" });
      return;
    }
  } else {
    console.warn("NOWPAYMENTS_IPN_SECRET not set — accepting IPN without signature check");
  }
  const orderId = String(body.order_id || "");
  const paymentStatus = body.payment_status;
  const paymentId = body.payment_id != null ? String(body.payment_id) : "";
  if (orderId) {
    const updated = markPendingFromIpn(DATA_DIR, orderId, paymentStatus, paymentId);
    if (updated) {
      const ipnStatus = isPaidStatus(paymentStatus)
        ? updated.job_id
          ? "placed"
          : "crypto_paid"
        : "awaiting_crypto";
      persistPendingCheckoutOrder(updated, {
        status: ipnStatus,
        job_id: updated.job_id || "",
        crypto_payment_status: paymentStatus || updated.payment_status || "",
      });
    }
  }
  if (orderId && (paymentStatus === "finished" || paymentStatus === "confirmed")) {
    try {
      const fin = await finalizeCheckout({
        dataDir: DATA_DIR,
        checkoutId: orderId,
        placeOrder: placeOrderForPending,
      });
      if (fin.ok && fin.job_id) {
        const pending = findPending(DATA_DIR, orderId);
        if (!pending?.rewards_payload) persistQueuedCryptoOrder(pending, fin.job_id);
      }
    } catch (e) {
      console.warn("NOWPayments IPN finalize:", e.message);
    }
  }
  res.json({ ok: true });
});

function brandsForStorefront(extraBrands = []) {
  return getMergedBrands(extraBrands).map((b) => {
    const ordering_paused = isWoolixOfflineSlug(b.slug);
    return { ...b, ordering_paused };
  });
}

app.get("/api/brands", (_req, res) => {
  const c = readStoreConfig();
  res.json(brandsForStorefront(c.brands || []));
});

app.get("/api/brands/sync-meta", (_req, res) => {
  res.json(getSyncMeta() || { syncedAt: null });
});

app.post("/api/admin/sync-brands", async (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    const meta = await syncBrandsFromWoolix();
    res.json({ ok: true, meta });
  } catch (e) {
    res.status(502).json({ error: e.message || "Sync failed" });
  }
});

app.get("/api/admin/brands", (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const c = readStoreConfig();
  res.json(adminBrandsPayload(c.brands || []));
});

/** Live Woolix status + receipt readiness (customer owns order, or admin). */
/** Find an order by Woolix job ID (only jobs in our log). No login — ID must be unguessable. */
app.post("/api/orders/track", async (req, res) => {
  const jobId = String(req.body?.job_id || "").trim();
  if (!jobId) {
    res.status(400).json({ error: "job_id required" });
    return;
  }
  const logged = findLoggedOrder(jobId);
  const pending = findPendingByJobId(DATA_DIR, jobId);
  if (!logged && !pending) {
    res.status(404).json({
      error: "No order found with that ID. Check the code from checkout or sign in with the same email you used.",
    });
    return;
  }
  if (isCvsLoggedOrder(logged)) {
    const order = await enrichCvsLoggedOrder(logged);
    res.json(cvsOrderStatusPayload(jobId, order, { admin: false }));
    return;
  }
  const woolix = await fetchWoolixOrder(jobId);
  if (!woolix.ok) {
    const code = woolix.status === 404 ? 404 : 502;
    const body = foodOrderErrorForCustomer(woolix.error || "Could not load order status");
    res.status(code).json({ error: body.error });
    return;
  }
  const order = syncLoggedOrderFromWoolix(jobId, woolix.data) || logged;
  const status = normalizeWoolixStatus(woolix.data);
  res.json(foodOrderStatusForCustomer({ jobId, status, order, woolixBody: woolix.data }));
});

app.get("/api/orders/:jobId/status", async (req, res) => {
  const jobId = String(req.params.jobId || "").trim();
  if (!jobId) {
    res.status(400).json({ error: "job_id required" });
    return;
  }
  const access = canAccessOrderJob(req, res, jobId);
  if (!access.ok) return;

  const logged = access.order || findLoggedOrder(jobId);
  if (isCvsLoggedOrder(logged)) {
    const order = await enrichCvsLoggedOrder(logged);
    res.json(cvsOrderStatusPayload(jobId, order, { admin: access.admin }));
    return;
  }

  const woolix = await fetchWoolixOrder(jobId);
  if (!woolix.ok) {
    if (access.admin && logged) {
      const st = String(logged.status || "").toLowerCase();
      res.json({
        ok: true,
        job_id: jobId,
        status: st || "placed",
        receipt_ready: st === "confirmed",
        order: logged,
        woolix: woolix.data || null,
        woolix_live: false,
        woolix_error: woolix.error || "Could not refresh from Woolix",
      });
      return;
    }
    const code = woolix.status === 404 ? 404 : 502;
    const body = foodOrderErrorForCustomer(woolix.error || "Could not load order status");
    res.status(code).json({ error: body.error });
    return;
  }
  const order = syncLoggedOrderFromWoolix(jobId, woolix.data) || logged;
  const liveStatus = normalizeWoolixStatus(woolix.data);
  const status =
    String(order?.status || "").toLowerCase() === "confirmed" && liveStatus === "failed"
      ? "confirmed"
      : liveStatus;
  respondFoodOrderStatus(res, req, {
    jobId,
    woolix,
    order: enrichOrderWoolixFields(order, woolix.data),
    status,
    woolix_live: true,
    woolix_live_status: liveStatus,
  });
});

app.get("/api/orders/:jobId/receipt.png", async (req, res) => {
  const jobId = String(req.params.jobId || "").trim();
  if (!jobId) {
    res.status(400).json({ error: "job_id required" });
    return;
  }
  const access = canAccessOrderJob(req, res, jobId);
  if (!access.ok) return;

  const logged = access.order || findLoggedOrder(jobId);
  const loggedConfirmed = String(logged?.status || "").toLowerCase() === "confirmed";
  const brandSlug = logged?.brand || "";

  const woolix = await fetchWoolixOrder(jobId);
  if (!woolix.ok) {
    if (access.admin && loggedConfirmed) {
      const streamed = await streamWoolixReceiptPng(jobId, brandSlug, res);
      if (streamed) return;
      res.status(502).json({
        error: woolix.error || "Could not load confirmation image",
        receipt_url: logged?.receipt_url || "",
      });
      return;
    }
    const body = foodOrderErrorForCustomer(woolix.error || "Could not verify order");
    res.status(502).json({ error: body.error });
    return;
  }

  const woolixSt = normalizeWoolixStatus(woolix.data);
  const allowReceipt =
    woolixSt === "confirmed" || (access.admin && loggedConfirmed);
  if (!allowReceipt) {
    if (woolixSt === "failed") {
      const body = foodOrderErrorForCustomer(
        woolix.data.error || woolix.data.message || "Order failed — no confirmation image.",
      );
      res.status(404).json({ error: body.error });
      return;
    }
    res.status(404).json({ error: "Receipt not ready — still preparing with the restaurant." });
    return;
  }

  const streamed = await streamWoolixReceiptPng(
    jobId,
    brandSlug || woolix.data?.brand || "",
    res,
  );
  if (streamed) return;

  const receiptUrl =
    woolix.data?.receipt?.receipt_url || woolix.data?.receipt_url || logged?.receipt_url || "";
  res.status(502).json({
    error: customerFacingMessage("", "Confirmation image is not available yet."),
    receipt_url: receiptUrl,
  });
});

app.get("/api/cvs/offers", async (_req, res) => {
  const woolix = await fetchCvsOffersUpstream();
  if (!woolix.ok) {
    const code = woolix.status === 503 ? 503 : 502;
    res
      .status(code)
      .json({ error: customerFacingMessage(woolix.error, "Could not load CVS coupons right now.") });
    return;
  }
  const cvsCfg = mergeCvsConfig(readStoreConfig().cvs);
  const offers = (woolix.data.offers || []).map((o) => {
    const price = customerPriceForOffer(o, cvsCfg, cvsListCreditUsd(woolix.data, o));
    const avail = o.available != null ? Number(o.available) : null;
    const row = {
      offer: o.offer,
      label: o.label || `CVS $${o.offer} off`,
      price,
      available: avail,
      max_qty: o.max_qty != null ? Number(o.max_qty) : 20,
      sold_out: false,
    };
    row.sold_out = isCvsOfferSoldOut(row);
    return row;
  });
  res.json({ ok: true, offers: sortCvsOffersForDisplay(offers) });
});

app.post("/api/cvs/purchase", async (req, res) => {
  const cfg = readStoreConfig();
  const balCfg = mergePayments(cfg.payments).balance;
  if (balCfg.enabled === false) {
    res.status(400).json({ error: "Pay with balance is not enabled." });
    return;
  }
  const user = requireSessionUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const offer = Number(body.offer);
  const qty = Math.max(1, Math.min(20, Math.floor(Number(body.qty) || 1)));
  if (!Number.isFinite(offer) || offer <= 0) {
    res.status(400).json({ error: "Invalid coupon offer." });
    return;
  }
  const woolix = await fetchCvsOffersUpstream();
  if (!woolix.ok) {
    res.status(502).json({ error: woolix.error || "Could not verify offer" });
    return;
  }
  const row = (woolix.data.offers || []).find((o) => Number(o.offer) === offer);
  if (!row) {
    res.status(404).json({ error: "That coupon is not available." });
    return;
  }
  if (isCvsOfferSoldOut(row)) {
    res.status(409).json({ error: "Sold out." });
    return;
  }
  const cvsCfg = mergeCvsConfig(cfg.cvs);
  const unit = customerPriceForOffer(row, cvsCfg, cvsListCreditUsd(woolix.data, row));
  const total = roundPrice(unit * qty);
  if (total <= 0) {
    res.status(400).json({ error: "This item is not available for purchase right now." });
    return;
  }
  let deducted = false;
  try {
    deductBalance(DATA_DIR, user.id, total, `CVS coupons ($${offer} × ${qty})`);
    deducted = true;
    const bought = await purchaseCvsFromWoolix(getCvsPurchaseCtx(), offer, qty);
    const { order, woolixOrderId, coupons, st, woolixCost, creditsUsed, creditsRemaining } = bought;
    if (!coupons.length) {
      console.warn("CVS purchase: no coupons in Woolix response", { woolixOrderId, status: order.status });
    }
    upsertOrder(DATA_DIR, {
      id: randomUUID(),
      logged_at: new Date().toISOString(),
      job_id: woolixOrderId,
      woolix_cvs_order_id: woolixOrderId,
      status: st === "partial" ? "queued" : "confirmed",
      brand: "cvs",
      brand_name: "CVS",
      store_name: "Coupons",
      items_summary: order.label || `CVS $${bought.offer} off × ${bought.qty}`,
      cvs_label: order.label || `CVS $${bought.offer} off`,
      payment_method: "balance",
      balance_charged: total,
      customer_total: moneyUsd(total),
      woolix_cost_usd: woolixCost > 0 ? woolixCost : null,
      api_subtotal: woolixCost > 0 ? moneyUsd(woolixCost) : null,
      credits_used: creditsUsed,
      credits_remaining: creditsRemaining,
      user_id: user.id,
      user_email: user.email,
      cvs_coupons: coupons,
    });
    syncUsersToStoreConfig();
    const fresh = publicUser(findUserById(DATA_DIR, user.id));
    res.json({
      ok: true,
      status: order.status,
      order_id: woolixOrderId,
      coupons,
      pending_coupons: !coupons.length,
      total,
      unit_price: unit,
      balance: fresh?.balance ?? 0,
    });
  } catch (e) {
    if (deducted) {
      try {
        creditBalance(DATA_DIR, user.id, total, "CVS purchase failed — refund");
        syncUsersToStoreConfig();
      } catch {
        /* */
      }
    }
    const code = e.message === "Insufficient balance." ? 402 : e.status || 502;
    res.status(code).json({
      error: customerFacingMessage(e.message, "Could not complete your purchase."),
      code: e.code || null,
    });
  }
});

app.get("/api/chevron/offers", async (_req, res) => {
  const woolix = await fetchChevronOffersUpstream();
  if (!woolix.ok) {
    res
      .status(woolix.status === 503 ? 503 : 502)
      .json({
        error: customerFacingMessage(woolix.error, "Could not load rewards right now."),
      });
    return;
  }
  const chevronCfg = mergeChevronConfig(readStoreConfig().chevron);
  const offers = mapChevronOffersForStore(woolix.data.offers, chevronCfg);
  res.json({ ok: true, offers });
});

app.post("/api/chevron/purchase", async (req, res) => {
  const cfg = readStoreConfig();
  const balCfg = mergePayments(cfg.payments).balance;
  if (balCfg.enabled === false) {
    res.status(400).json({ error: "Pay with balance is not enabled." });
    return;
  }
  const user = requireSessionUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const offer = String(body.offer || CHEVRON_OFFER_CODE).toLowerCase();
  const qty = Math.max(1, Math.min(20, Math.floor(Number(body.qty) || 1)));
  if (offer !== CHEVRON_OFFER_CODE) {
    res.status(400).json({ error: "Invalid Chevron & Texaco offer." });
    return;
  }
  const woolix = await fetchChevronOffersUpstream();
  if (!woolix.ok) {
    res
      .status(502)
      .json({ error: customerFacingMessage(woolix.error, "Could not verify this offer.") });
    return;
  }
  const row = (woolix.data.offers || []).find((o) => String(o.offer) === CHEVRON_OFFER_CODE);
  if (!row) {
    res.status(404).json({ error: "Chevron & Texaco rewards are not available right now." });
    return;
  }
  if (isCvsOfferSoldOut(row)) {
    res.status(409).json({ error: "Sold out." });
    return;
  }
  const chevronCfg = mergeChevronConfig(cfg.chevron);
  const unit = customerPriceForChevronOffer(row, chevronCfg);
  const total = roundPrice(unit * qty);
  if (total <= 0) {
    res.status(400).json({ error: "This item is not available for purchase right now." });
    return;
  }
  let deducted = false;
  try {
    deductBalance(
      DATA_DIR,
      user.id,
      total,
      `Chevron & Texaco Rewards × ${qty}`,
    );
    deducted = true;
    const bought = await purchaseCvsFromWoolix(getChevronPurchaseCtx(), offer, qty);
    const { order, woolixOrderId, coupons, st, woolixCost, creditsUsed, creditsRemaining } = bought;
    if (!coupons.length) {
      console.warn("Chevron purchase: no coupons in Woolix response", {
        woolixOrderId,
        status: order.status,
      });
    }
    upsertOrder(DATA_DIR, {
      id: randomUUID(),
      logged_at: new Date().toISOString(),
      job_id: woolixOrderId,
      woolix_cvs_order_id: woolixOrderId,
      status: st === "partial" ? "queued" : "confirmed",
      brand: "chevron",
      brand_name: "Chevron & Texaco",
      store_name: "Rewards",
      items_summary: order.label || `Chevron & Texaco Rewards × ${bought.qty}`,
      cvs_label: order.label || "Chevron & Texaco Rewards",
      payment_method: "balance",
      balance_charged: total,
      customer_total: moneyUsd(total),
      woolix_cost_usd: woolixCost > 0 ? woolixCost : null,
      api_subtotal: woolixCost > 0 ? moneyUsd(woolixCost) : null,
      credits_used: creditsUsed,
      credits_remaining: creditsRemaining,
      user_id: user.id,
      user_email: user.email,
      cvs_coupons: coupons,
    });
    syncUsersToStoreConfig();
    const fresh = publicUser(findUserById(DATA_DIR, user.id));
    res.json({
      ok: true,
      status: order.status,
      order_id: woolixOrderId,
      coupons,
      pending_coupons: !coupons.length,
      total,
      unit_price: unit,
      balance: fresh?.balance ?? 0,
    });
  } catch (e) {
    if (deducted) {
      try {
        creditBalance(DATA_DIR, user.id, total, "Chevron purchase failed — refund");
        syncUsersToStoreConfig();
      } catch {
        /* */
      }
    }
    const code = e.message === "Insufficient balance." ? 402 : e.status || 502;
    res.status(code).json({
      error: customerFacingMessage(e.message, "Could not complete your purchase."),
      code: e.code || null,
    });
  }
});

app.get("/api/cfa/rewards", async (_req, res) => {
  const woolix = await fetchCfaCatalogUpstream();
  if (!woolix.ok) {
    res
      .status(woolix.status === 503 ? 503 : 502)
      .json({ error: customerFacingMessage(woolix.error, "Could not load Chick-fil-A menu right now.") });
    return;
  }
  const creditUsd = woolixCreditUsdRate();
  const cfaCfg = mergeCfaConfig(readStoreConfig().cfa);
  const offers = mapCfaRewardsForStore(woolix.data, cfaCfg, creditUsd);
  const breakfast = offers.filter((o) => o.daypart === "breakfast");
  const lunch = offers.filter((o) => o.daypart === "lunch" || o.daypart === "any");
  res.json({ ok: true, offers, breakfast, lunch, credit_usd: creditUsd });
});

app.get("/api/cfa/stores", async (req, res) => {
  const zip = String(req.query.zip || "").trim();
  const woolix = await fetchCfaStores(API_BASE, API_KEY, zip);
  if (!woolix.ok) {
    res
      .status(woolix.status === 400 ? 400 : woolix.status === 503 ? 503 : 502)
      .json({ error: customerFacingMessage(woolix.error, "Could not find stores.") });
    return;
  }
  res.json({ ok: true, stores: woolix.data.stores || [], total: woolix.data.total ?? 0 });
});

app.get("/api/cfa/options", async (req, res) => {
  const reward_name = String(req.query.reward_name || req.query.reward || "").trim();
  const location_number = String(req.query.location_number || req.query.store || "").trim();
  const woolix = await fetchCfaOptions(API_BASE, API_KEY, {
    reward_name,
    location_number: location_number || undefined,
  });
  if (!woolix.ok) {
    res
      .status(woolix.status === 400 ? 400 : 502)
      .json({ error: customerFacingMessage(woolix.error, "Could not load options.") });
    return;
  }
  res.json({ ok: true, ...woolix.data });
});

app.get("/api/cfa/orders/:jobId/qrcode.png", async (req, res) => {
  const jobId = String(req.params.jobId || "").trim();
  if (!jobId) {
    res.status(400).json({ error: "job_id required" });
    return;
  }
  const access = canAccessOrderJob(req, res, jobId);
  if (!access.ok) return;
  const logged = access.order || findLoggedOrder(jobId);
  if (!isCfaLoggedOrder(logged)) {
    res.status(404).json({ error: "QR code not found for this order." });
    return;
  }
  const woolixOrderId = cfaWoolixQrOrderId(logged, jobId);
  const ok = await streamCfaQrPng(API_BASE, API_KEY, woolixOrderId, res);
  if (!ok) res.status(404).json({ error: "QR code not ready yet." });
});

app.post("/api/cfa/purchase", async (req, res) => {
  const cfg = readStoreConfig();
  const balCfg = mergePayments(cfg.payments).balance;
  if (balCfg.enabled === false) {
    res.status(400).json({ error: "Pay with balance is not enabled." });
    return;
  }
  const user = requireSessionUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const location_number = String(body.location_number || body.store || "").trim();
  if (!location_number) {
    res.status(400).json({ error: "Pick a restaurant." });
    return;
  }
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length && (body.reward_name || body.reward)) {
    items.push({ reward_name: String(body.reward_name || body.reward).trim() });
  }
  if (!items.length) {
    res.status(400).json({ error: "Add at least one menu item." });
    return;
  }
  const first_name = String(body.first_name || "").trim().slice(0, 40);
  const last_name = String(body.last_name || "").trim().slice(0, 40);
  if (!first_name || !last_name) {
    res.status(400).json({ error: "Enter pickup first and last name." });
    return;
  }
  const rewards_payload = {
    kind: "cfa",
    items,
    location_number,
    fulfillment_method: Number(body.fulfillment_method) === 2 ? 2 : 1,
    first_name,
    last_name,
    selections:
      body.selections && typeof body.selections === "object" && !Array.isArray(body.selections)
        ? body.selections
        : {},
  };
  let deducted = false;
  let total = 0;
  try {
    const quoted = await quoteRewardsCheckout(rewards_payload, rewardsFulfillDeps({}));
    total = quoted.total;
    deductBalance(
      DATA_DIR,
      user.id,
      total,
      items.length > 1 ? `Chick-fil-A × ${items.length}` : `Chick-fil-A: ${quoted.lines?.[0]?.label || "reward"}`,
    );
    deducted = true;
    const batchId = randomUUID();
    const summary =
      items.length > 1
        ? `Chick-fil-A × ${items.length}`
        : `Chick-fil-A: ${quoted.lines?.[0]?.label || "reward"}`;
    upsertOrder(DATA_DIR, {
      id: randomUUID(),
      logged_at: new Date().toISOString(),
      job_id: batchId,
      status: "processing",
      brand: "cfa",
      brand_name: "Chick-fil-A",
      store_name: location_number,
      items_summary: summary,
      cvs_label: quoted.lines?.[0]?.label || "Chick-fil-A Rewards",
      payment_method: "balance",
      balance_charged: total,
      customer_total: moneyUsd(total),
      user_id: user.id,
      user_email: user.email,
    });
    syncUsersToStoreConfig();
    const fresh = publicUser(findUserById(DATA_DIR, user.id));
    res.json({
      ok: true,
      status: "processing",
      poll: true,
      order_id: batchId,
      coupons: [],
      total,
      balance: fresh?.balance ?? 0,
    });

    void (async () => {
      try {
        const result = await fulfillRewardsCryptoPurchase(rewards_payload, {
          ...rewardsFulfillDeps({}),
          userId: user.id,
          userEmail: user.email,
        });
        const row = result.rewards_order || {};
        upsertOrder(DATA_DIR, {
          ...row,
          job_id: batchId,
          job_ids: result.job_ids,
          status: result.status || "confirmed",
          payment_method: "balance",
          balance_charged: total,
          customer_total: moneyUsd(total),
          user_id: user.id,
          user_email: user.email,
        });
      } catch (e) {
        console.error("CFA balance purchase failed", batchId, e.message);
        try {
          creditBalance(DATA_DIR, user.id, total, "Chick-fil-A order failed — refund");
          syncUsersToStoreConfig();
        } catch {
          /* */
        }
        upsertOrder(DATA_DIR, {
          job_id: batchId,
          status: "failed",
          error: customerFacingMessage(e.message, "Could not complete your order."),
        });
      }
    })();
  } catch (e) {
    if (deducted) {
      try {
        creditBalance(DATA_DIR, user.id, total, "Chick-fil-A order failed — refund");
        syncUsersToStoreConfig();
      } catch {
        /* */
      }
    }
    const code = e.message === "Insufficient balance." ? 402 : e.status || 502;
    res.status(code).json({
      error: customerFacingMessage(e.message, "Could not complete your order."),
      code: e.code || null,
    });
  }
});

app.get("/api/orders/mine", (req, res) => {
  const user = requireSessionUser(req, res);
  if (!user) return;
  const email = String(user.email || "").toLowerCase();
  const list = readOrders().filter(
    (o) =>
      (o.user_id && o.user_id === user.id) ||
      (email && String(o.user_email || "").toLowerCase() === email),
  );
  res.json({ orders: list.slice(0, 150) });
});

/* ——— Order log (customer site posts on confirm/fail) ——— */
app.post("/api/orders/log", (req, res) => {
  const body = req.body || {};
  if (!body.job_id) {
    res.status(400).json({ error: "job_id required" });
    return;
  }
  let entry = {
    id: randomUUID(),
    logged_at: new Date().toISOString(),
    job_id: String(body.job_id),
    status:
      body.status === "queued" && body.job_id
        ? "placed"
        : body.status || "confirmed",
    zip: body.zip || "",
    brand: body.brand || "",
    brand_name: body.brand_name || "",
    store_name: body.store_name || "",
    mode: body.mode || "",
    customer_name: body.customer_name || "",
    order_ref: body.order_ref || "",
    total: body.total ?? "",
    subtotal: body.subtotal ?? "",
    api_subtotal: body.api_subtotal ?? "",
    tax: body.tax ?? "",
    delivery_fee: body.delivery_fee ?? "",
    service_fees: body.service_fees ?? "",
    credits_used: body.credits_used ?? null,
    credits_remaining: body.credits_remaining ?? null,
    items_summary: body.items_summary || "",
    error: body.error || "",
    payment_method: body.payment_method || "",
    cart_code: body.cart_code || "",
    service_fee: body.service_fee ?? null,
    customer_total: body.customer_total ?? "",
    user_id: body.user_id || "",
    user_email: body.user_email || "",
    crypto_checkout_id: body.crypto_checkout_id || "",
    crypto_amount_usd: body.crypto_amount_usd ?? null,
    crypto_provider: body.crypto_provider || "",
    nowpayments_payment_id: body.nowpayments_payment_id || "",
    nowpayments_invoice_id: body.nowpayments_invoice_id || "",
  };
  entry = enrichOrderWithPendingCrypto(DATA_DIR, entry);
  let list = readOrders();
  const ix = list.findIndex((o) => o.job_id === entry.job_id);
  if (ix >= 0) list[ix] = mergeOrderPatch(list[ix], entry);
  else list.unshift(entry);

  if (entry.status === "failed") {
    const r = refundBalanceForFailedJobInList(DATA_DIR, list, entry.job_id, {
      status: "failed",
      error: entry.error || "",
    });
    list = r.list;
    if (r.refunded) syncUsersToStoreConfig();
  }

  if (entry.credits_remaining != null || body.credit_remaining != null) {
    writeWoolixSnapshot(DATA_DIR, {
      credits_remaining: entry.credits_remaining ?? body.credit_remaining,
      job_id: entry.job_id,
      source: "order_log",
    });
  }
  writeOrders(list);
  res.json({ ok: true });
});

/** Customer reports Woolix job status; refunds balance if job failed after pay-with-balance. */
app.post("/api/orders/job-update", (req, res) => {
  const user = requireSessionUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const jobId = String(body.job_id || "").trim();
  const status = String(body.status || "").trim().toLowerCase();
  if (!jobId) {
    res.status(400).json({ error: "job_id required" });
    return;
  }
  let list = readOrders();
  const ix = list.findIndex((o) => String(o.job_id) === jobId);
  if (ix < 0) {
    res.status(404).json({ error: "Order not found on server." });
    return;
  }
  if (list[ix].user_id && list[ix].user_id !== user.id) {
    res.status(403).json({ error: "Not your order." });
    return;
  }
  list[ix] = mergeOrderPatch(list[ix], {
    status: status || list[ix].status,
    error: body.error != null ? String(body.error) : list[ix].error,
    logged_at: new Date().toISOString(),
  });

  let refunded = false;
  let refundAmount = null;
  let balance = publicUser(user)?.balance ?? user.balance;

  if (status === "failed") {
    const r = refundBalanceForFailedJobInList(DATA_DIR, list, jobId, {
      status: "failed",
      error: body.error != null ? String(body.error) : "",
    });
    list = r.list;
    refunded = r.refunded;
    refundAmount = r.amount ?? null;
    if (r.balance != null) balance = r.balance;
    if (r.refunded) syncUsersToStoreConfig();
  }

  writeOrders(list);
  res.json({ ok: true, refunded, refund_amount: refundAmount, balance });
});

app.post("/api/orders/pay-balance", async (req, res) => {
  const cfg = readStoreConfig();
  const balCfg = mergePayments(cfg.payments).balance;
  if (balCfg.enabled === false) {
    res.status(400).json({ error: "Pay with balance is not enabled." });
    return;
  }
  const user = requireSessionUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const woolixPayload = normalizeWoolixOrderPayload(body.woolix_payload);
  if (!woolixPayload || typeof woolixPayload !== "object") {
    res.status(400).json({ error: "woolix_payload required" });
    return;
  }
  try {
    assertWoolixPayloadOrderable(woolixPayload);
    if (body.brand) assertFoodBrandOrderable(body.brand);
  } catch (e) {
    res.status(e.status || 503).json({ error: e.message, code: e.code || "BRAND_OFFLINE" });
    return;
  }
  const total = Number(body.price_amount);
  if (!Number.isFinite(total) || total <= 0) {
    res.status(400).json({ error: "Invalid order total." });
    return;
  }
  let deducted = false;
  try {
    deductBalance(DATA_DIR, user.id, total, `${SITE_NAME} order`);
    deducted = true;
    const placed = await placeWoolixOrder(woolixPayload);
    const name = String(body.customer_name || user.name || "").trim();
    const entry = {
      id: randomUUID(),
      logged_at: new Date().toISOString(),
      job_id: placed.job_id,
      status: "placed",
      zip: body.zip || "",
      brand: body.brand || "",
      brand_name: body.brand_name || "",
      store_name: body.store_name || "",
      mode: body.mode || "",
      customer_name: name || user.email,
      order_ref: "",
      total: body.customer_total != null ? String(body.customer_total) : moneyUsd(total),
      subtotal: body.subtotal ?? "",
      items_summary: body.items_summary || "",
      payment_method: "balance",
      balance_charged: total,
      service_fee: 0,
      customer_total: body.customer_total != null ? String(body.customer_total) : moneyUsd(total),
      user_id: user.id,
      user_email: user.email,
      error: "",
      refunded_at: "",
    };
    upsertOrder(DATA_DIR, entry);
    syncUsersToStoreConfig();
    const fresh = publicUser(findUserById(DATA_DIR, user.id));
    res.json({ ok: true, job_id: placed.job_id, balance: fresh?.balance ?? 0 });
  } catch (e) {
    if (deducted) {
      try {
        creditBalance(DATA_DIR, user.id, total, "Order failed — refund");
        syncUsersToStoreConfig();
      } catch {
        /* */
      }
    }
    const code = e.message === "Insufficient balance." ? 402 : 502;
    res.status(code).json({ error: e.message || "Order failed" });
  }
});

function moneyUsd(n) {
  return `$${(Number(n) || 0).toFixed(2)}`;
}

/* ——— Admin API ——— */
app.get("/api/admin/users", (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const q = String(req.query.q || "").trim();
  res.json({ users: listUsers(DATA_DIR, { q, limit: 200 }) });
});

app.get("/api/admin/users/:userId", (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const detail = adminUserDetail(DATA_DIR, req.params.userId);
  if (!detail) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  res.json({ user: detail });
});

app.get("/api/admin/data-status", (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const users = listUsers(DATA_DIR, { limit: 10_000 });
  const orders = readOrders();
  const cfg = readStoreConfig();
  res.json({
    persistence: persistenceStatus(DATA_DIR),
    users_count: users.length,
    orders_count: orders.length,
    config_accounts_mirror: Array.isArray(cfg.customer_accounts) ? cfg.customer_accounts.length : 0,
    has_users_backup: fs.existsSync(USERS_FILE + ".bak"),
    data_dir: DATA_DIR,
  });
});

app.get("/api/admin/woolix", async (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  let live = null;
  if (String(req.query.refresh || "") === "1") {
    live = await pollWoolixCreditsLive();
  }
  res.json({ woolix: woolixSummary(), live });
});

app.post("/api/admin/woolix/refresh", async (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const live = await pollWoolixCreditsLive();
  res.status(live.ok ? 200 : 502).json({ ...live, woolix: woolixSummary() });
});

app.post("/api/admin/users/:userId/balance", (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const amount = Number(req.body?.amount);
  const note = String(req.body?.note || "Admin credit").slice(0, 200);
  if (!Number.isFinite(amount) || amount === 0) {
    res.status(400).json({ error: "Enter a non-zero amount (positive to add, negative to deduct)." });
    return;
  }
  try {
    const row = adjustBalance(DATA_DIR, req.params.userId, amount, { note, by: "admin" });
    syncUsersToStoreConfig();
    res.json({ ok: true, user: publicUser(row) });
  } catch (e) {
    res.status(400).json({ error: e.message || "Could not update balance" });
  }
});

/* ——— Admin API ——— */
/** Admin: refresh NOWPayments status and place the Woolix order when paid. */
app.post("/api/admin/crypto/confirm", async (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  let checkoutId = String(req.body?.checkout_id || "").trim();
  const jobId = String(req.body?.job_id || "").trim();
  if (!checkoutId && jobId) {
    const byJob = findPendingByJobId(DATA_DIR, jobId);
    if (byJob) checkoutId = byJob.id;
  }
  if (!checkoutId) {
    res.status(400).json({ ok: false, outcome: "error", message: "checkout_id required" });
    return;
  }

  const sync = await syncPendingPaymentFromProvider(DATA_DIR, checkoutId);
  if (!sync.pending) {
    res.status(404).json({ ok: false, outcome: "error", message: sync.error || "Checkout not found" });
    return;
  }

  let p = sync.pending;
  const st = sync.remote_status || p.payment_status || "unknown";
  const payable = sync.paid || sync.admin_payable;

  if (p.job_id) {
    persistPendingCheckoutOrder(p, { status: "placed", job_id: p.job_id, crypto_payment_status: st });
    res.json({
      ok: true,
      outcome: "already_placed",
      message: payable
        ? `Queued = order is with the restaurant (Woolix job ${p.job_id}). Crypto: ${st}.`
        : `Order already placed (job ${p.job_id}). NOWPayments status: ${st}.`,
      job_id: p.job_id,
      payment_status: st,
      checkout_id: checkoutId,
    });
    return;
  }

  if (!payable) {
    const hint = sync.fetch_error ? ` (${sync.fetch_error})` : "";
    res.status(422).json({
      ok: false,
      outcome: "awaiting_payment",
      message: `Payment not ready — NOWPayments status: ${st}${hint}`,
      payment_status: st,
      checkout_id: checkoutId,
    });
    return;
  }

  if (!isPaidStatus(p.payment_status) && isAdminPayableStatus(st)) {
    p = { ...p, status: "paid", payment_status: st };
    upsertPending(DATA_DIR, p);
  }

  try {
    const result = await finalizeCheckout({
      dataDir: DATA_DIR,
      checkoutId,
      placeOrder: placeOrderForPending,
    });
    if (result.ok && result.job_id) {
      p = findPending(DATA_DIR, checkoutId);
      persistPendingCheckoutOrder(p, { status: "placed", job_id: result.job_id });
      res.json({
        ok: true,
        outcome: "placed",
        message: `Success — restaurant order placed (Woolix job ${result.job_id})`,
        job_id: result.job_id,
        payment_status: result.payment_status || sync.remote_status || "",
        checkout_id: checkoutId,
      });
      return;
    }
    res.status(422).json({
      ok: false,
      outcome: result.status || "awaiting_payment",
      message: result.message || "Could not place order after payment",
      payment_status: sync.remote_status || p.payment_status || "",
      checkout_id: checkoutId,
    });
  } catch (e) {
    res.status(502).json({
      ok: false,
      outcome: "error",
      message: e.message || "Failed to place order",
      checkout_id: checkoutId,
    });
  }
});

app.get("/api/admin/orders", (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    runStaleCryptoCleanup(DATA_DIR);
  } catch {
    /* */
  }
  const q = String(req.query.status || "").trim();
  let list = readOrders();
  for (const p of readPending(DATA_DIR)) {
    const cid = String(p.id || "");
    const ix = cid ? list.findIndex((o) => String(o.crypto_checkout_id || "") === cid) : -1;
  const rowStatus = p.job_id ? "placed" : isPaidStatus(p.payment_status) ? "crypto_paid" : "awaiting_crypto";
    const fresh = buildOrderFromPending(p, {
      logged_at: p.created_at || new Date().toISOString(),
      status: rowStatus,
      job_id: p.job_id || "",
      crypto_payment_status: p.payment_status || "",
    });
    if (ix >= 0) list[ix] = mergeOrderPatch(list[ix], fresh);
    else list.push(fresh);
  }
  list.sort((a, b) => String(b.logged_at || "").localeCompare(String(a.logged_at || "")));
  if (q === "placed")
    list = list.filter((o) => isPlacedFoodStatus(o.status, o));
  else if (q) list = list.filter((o) => o.status === q);
  const limit = Math.min(500, Number(req.query.limit) || 100);
  res.json({ orders: list.slice(0, limit), total: list.length });
});

app.get("/api/admin/stats", (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const list = readOrders();
  const today = new Date().toISOString().slice(0, 10);
  const todayList = list.filter((o) => o.logged_at?.startsWith(today));
  const confirmed = list.filter((o) => o.status === "confirmed");
  const users = listUsers(DATA_DIR, { limit: 10_000 });
  res.json({
    total_orders: list.length,
    total_confirmed: confirmed.length,
    today_orders: todayList.length,
    today_confirmed: todayList.filter((o) => o.status === "confirmed").length,
    failed: list.filter((o) => o.status === "failed").length,
    user_count: users.length,
    business: summarizeBusinessFromOrders(list),
    woolix: woolixSummary(),
  });
});

app.get("/api/admin/cvs/offers", async (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const woolix = await fetchCvsOffersUpstream();
  if (!woolix.ok) {
    res.status(woolix.status === 503 ? 503 : 502).json({ error: woolix.error || "Could not load CVS offers" });
    return;
  }
  const cvsCfg = mergeCvsConfig(readStoreConfig().cvs);
  const byOffer = {};
  for (const o of woolix.data.offers || []) {
    const denom = Number(o.offer);
    if (!Number.isFinite(denom) || denom <= 0) continue;
    const rate = cvsListCreditUsd(woolix.data, o);
    const cost = woolixOfferCostUsd(o, rate);
    byOffer[String(denom)] = {
      cost,
      creditsPerCoupon: cvsCreditsPerCoupon(o),
      customerPrice: customerPriceForOffer(o, cvsCfg, rate),
      available: o.available != null ? Number(o.available) : null,
    };
  }
  res.json({ ok: true, byOffer });
});

app.get("/api/admin/chevron/offers", async (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const woolix = await fetchChevronOffersUpstream();
  if (!woolix.ok) {
    res
      .status(woolix.status === 503 ? 503 : 502)
      .json({ error: woolix.error || "Could not load Chevron & Texaco offers" });
    return;
  }
  const chevronCfg = mergeChevronConfig(readStoreConfig().chevron);
  const byOffer = {};
  for (const o of woolix.data.offers || []) {
    const key = String(o.offer ?? CHEVRON_OFFER_CODE);
    byOffer[key] = {
      cost: woolixOfferCostUsd(o, woolixCreditUsdRate()),
      creditsPerCoupon: cvsCreditsPerCoupon(o),
      customerPrice: customerPriceForChevronOffer(o, chevronCfg),
      available: o.available != null ? Number(o.available) : null,
      label: o.label || "Chevron & Texaco Rewards account",
    };
  }
  if (!Object.keys(byOffer).length) {
    const cost = woolixOfferCostUsd({ offer: CHEVRON_OFFER_CODE }, woolixCreditUsdRate());
    byOffer[CHEVRON_OFFER_CODE] = {
      cost,
      creditsPerCoupon: cvsCreditsPerCoupon({}),
      customerPrice: customerPriceForChevronOffer({ offer: CHEVRON_OFFER_CODE }, chevronCfg),
      available: null,
      label: "Chevron & Texaco Rewards account",
    };
  }
  res.json({ ok: true, byOffer });
});

app.get("/api/admin/cfa/offers", async (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const woolix = await fetchCfaCatalogUpstream();
  if (!woolix.ok) {
    res
      .status(woolix.status === 503 ? 503 : 502)
      .json({ error: woolix.error || "Could not load Chick-fil-A menu" });
    return;
  }
  const creditUsd = woolixCreditUsdRate();
  const cfaCfg = mergeCfaConfig(readStoreConfig().cfa);
  const byOffer = {};
  for (const d of woolix.data.details || []) {
    const key = cfaRewardKey(d);
    if (!key) continue;
    byOffer[key] = {
      cost: cfaWholesaleUsd(d, creditUsd),
      credits: Number(d.credits) || null,
      woolix_retail: d.retail_price ?? null,
      menu_retail: cfaMenuRetailUsd(d) || null,
      customerPrice: customerPriceForCfaReward(d, cfaCfg, creditUsd),
      label: d.reward || key,
      expires_on: d.expires_on || null,
      daypart: d.daypart || null,
    };
  }
  res.json({ ok: true, byOffer, markupPercent: cfaCfg.markupPercent });
});

/** Re-read Woolix CVS order and estimate validity from expiration (no register check API). */
app.post("/api/admin/cvs/check", async (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const orderId = String(req.body?.order_id || req.body?.job_id || "").trim();
  if (!orderId) {
    res.status(400).json({ error: "order_id required (e.g. cvs_…)" });
    return;
  }
  const loggedHint = readOrders().find(
    (o) =>
      String(o.job_id) === orderId || String(o.woolix_cvs_order_id || "") === orderId,
  );
  const segment = rewardsSegmentForOrder(loggedHint || { brand: "cvs" });
  const woolix = await fetchRewardsWoolixOrderById(API_BASE, API_KEY, segment, orderId);
  if (!woolix.ok) {
    res.status(woolix.status === 404 ? 404 : 502).json({
      error: woolix.error || "Could not load rewards order from Woolix",
    });
    return;
  }
  const data = woolix.data || {};
  const coupons = enrichCouponsWithValidity(extractCvsCoupons(data));
  const logged = readOrders().find(
    (o) =>
      String(o.job_id) === orderId || String(o.woolix_cvs_order_id || "") === orderId
  );
  if (logged && coupons.length) {
    upsertOrder(DATA_DIR, {
      ...logged,
      cvs_coupons: coupons.map(({ validity: _v, ...c }) => c),
      woolix_cvs_order_id: woolixCvsOrderId(data) || orderId,
    });
  }
  res.json({
    ok: true,
    order_id: woolixCvsOrderId(data) || orderId,
    status: data.status || null,
    requested: data.requested ?? null,
    delivered: data.delivered ?? null,
    coupons,
    note:
      "Woolix does not offer a live CVS register validation API. Status is based on Woolix order data and coupon expiration time.",
  });
});

app.get("/api/admin/shop", async (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  let creditsLive = null;
  try {
    const live = await pollWoolixCreditsLive();
    if (live.ok) creditsLive = live.credits_remaining;
  } catch {
    /* */
  }
  try {
    const woolixSnap = woolixSummary();
    const upstream = await fetchCvsOffersUpstream();
    if (creditsLive == null && upstream.ok) {
      const fromOffers = upstream.data?.credits_remaining ?? upstream.data?.credit_remaining;
      if (fromOffers != null && fromOffers !== "") creditsLive = fromOffers;
    }
    const chevronUpstream = await fetchChevronOffersUpstream();
    const cfaUpstream = await fetchCfaCatalogUpstream();
    const creditUsd =
      (upstream.ok && Number(upstream.data?.credit_usd) > 0
        ? Number(upstream.data.credit_usd)
        : null) ?? woolixSnap.credit_usd_rate ?? woolixCreditUsdRate();
    const cfaCfg = mergeCfaConfig(readStoreConfig().cfa);
    const cfaOffers = cfaUpstream.ok
      ? mapCfaRewardsForStore(cfaUpstream.data, cfaCfg, creditUsd).map((o) => ({
          ...o,
          cost: cfaWholesaleUsd(
            (cfaUpstream.data.details || []).find((r) => cfaRewardKey(r) === o.offer),
            creditUsd,
          ),
        }))
      : [];
    const chevronOffers = chevronUpstream.ok
      ? mapChevronOffersForStore(chevronUpstream.data.offers, mergeChevronConfig(readStoreConfig().chevron)).map(
          (o) => ({
            ...o,
            cost: woolixOfferCostUsd(
              (chevronUpstream.data.offers || []).find((r) => String(r.offer) === String(o.offer)),
              creditUsd,
            ),
          }),
        )
      : [];
    const offers = upstream.ok
      ? (upstream.data.offers || []).map((o) => {
          const cost = woolixOfferCostUsd(o, cvsListCreditUsd(upstream.data, o));
          const avail = o.available != null ? Number(o.available) : null;
          const row = {
            offer: o.offer,
            label: o.label || `CVS $${o.offer} off`,
            cost,
            available: avail,
            max_qty: o.max_qty != null ? Number(o.max_qty) : 20,
            sold_out: false,
          };
          row.sold_out = isCvsOfferSoldOut(row);
          return row;
        })
      : [];
    res.json({
      ok: true,
      woolix: {
        credits_remaining: creditsLive ?? woolixSnap.credits_remaining,
        credit_usd_rate: creditUsd,
        total_credits_used: woolixSnap.total_credits_used,
      },
      cvs: {
        offers: sortCvsOffersForDisplay(offers),
        error: upstream.ok ? null : upstream.error || "Could not load CVS offers",
      },
      chevron: { offers: chevronOffers, error: chevronUpstream.ok ? null : chevronUpstream.error || "Unavailable" },
      cfa: { offers: cfaOffers, error: cfaUpstream.ok ? null : cfaUpstream.error || "Unavailable" },
      storefront_url: PUBLIC_ORIGIN || "",
    });
  } catch (e) {
    console.error("admin shop error", e);
    res.status(500).json({ error: customerFacingMessage(e.message, "Could not load admin shop.") });
  }
});

app.get("/api/admin/rewards-purchase/:jobId", async (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const order = findOrderForAdminPoll(req.params.jobId);
  if (!order) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  const st = String(order.status || "").toLowerCase();
  if (st === "processing") {
    res.json({ ok: true, status: "processing", poll: true, order_id: order.job_id });
    return;
  }
  if (st === "failed") {
    res.status(502).json({
      ok: false,
      status: "failed",
      error: order.error || "Purchase failed",
      order_id: order.job_id,
    });
    return;
  }
  let row = order;
  if (isCvsLoggedOrder(order) && order.brand !== "cfa") {
    try {
      row = await enrichCvsLoggedOrder(order);
    } catch {
      /* */
    }
  }
  const coupons = Array.isArray(row.cvs_coupons) ? row.cvs_coupons : [];
  const woolixId = row.woolix_cvs_order_id || row.job_id;
  res.json({
    ok: true,
    status: "complete",
    order_id: woolixId,
    local_order_id: row.job_id,
    coupons,
    pending_coupons: !coupons.length,
    woolix_cost_usd: row.woolix_cost_usd,
    credits_used: row.credits_used,
    credits_remaining: row.credits_remaining,
  });
});

app.post("/api/admin/chevron/purchase", async (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const body = req.body || {};
  const offer = String(body.offer || CHEVRON_OFFER_CODE).toLowerCase();
  const qty = Number(body.qty) || 1;
  const note = String(body.note || "").trim().slice(0, 120);
  if (offer !== CHEVRON_OFFER_CODE) {
    res.status(400).json({ error: "Invalid Chevron & Texaco offer." });
    return;
  }
  const localId = randomUUID();
  const loggedAt = new Date().toISOString();
  const adminEmail = String(body.admin_email || "admin").trim() || "admin";
  await handleAdminRewardsShopPurchase(
    res,
    localId,
    {
      logged_at: loggedAt,
      brand: "chevron",
      brand_name: "Chevron & Texaco",
      store_name: "Rewards",
      items_summary: `Chevron & Texaco Rewards × ${qty}${note ? ` (${note})` : ""} (buying…)`,
      cvs_label: "Chevron & Texaco Rewards",
      payment_method: "woolix_credits",
      buyer: "admin",
      balance_charged: 0,
      user_email: adminEmail,
    },
    () =>
      purchaseCvsFromWoolix(getChevronPurchaseCtx(), offer, qty, {
        waitForCouponsMs: 20_000,
      }).then((bought) => {
        const { order } = bought;
        return {
          ...bought,
          patch: {
            logged_at: loggedAt,
            brand: "chevron",
            brand_name: "Chevron & Texaco",
            store_name: "Rewards",
            items_summary:
              order.label ||
              `Chevron & Texaco Rewards × ${bought.qty}${note ? ` (${note})` : ""}`,
            cvs_label: order.label || "Chevron & Texaco Rewards",
            payment_method: "woolix_credits",
            buyer: "admin",
            balance_charged: 0,
            user_email: adminEmail,
          },
        };
      }),
  );
});

app.post("/api/admin/cvs/purchase", async (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const body = req.body || {};
  const offer = Number(body.offer);
  const qty = Number(body.qty) || 1;
  const note = String(body.note || "").trim().slice(0, 120);
  if (!Number.isFinite(offer) || offer <= 0) {
    res.status(400).json({ error: "Invalid coupon offer." });
    return;
  }
  const localId = randomUUID();
  const loggedAt = new Date().toISOString();
  const adminEmail = String(body.admin_email || "admin").trim() || "admin";
  await handleAdminRewardsShopPurchase(
    res,
    localId,
    {
      logged_at: loggedAt,
      brand: "cvs",
      brand_name: "CVS",
      store_name: "Coupons",
      items_summary: `CVS $${offer} off × ${qty}${note ? ` (${note})` : ""} (buying…)`,
      cvs_label: `CVS $${offer} off`,
      payment_method: "woolix_credits",
      buyer: "admin",
      balance_charged: 0,
      user_email: adminEmail,
    },
    () =>
      purchaseCvsFromWoolix(getCvsPurchaseCtx(), offer, qty, { waitForCouponsMs: 20_000 }).then(
        (bought) => {
          const { order } = bought;
          return {
            ...bought,
            patch: {
              logged_at: loggedAt,
              brand: "cvs",
              brand_name: "CVS",
              store_name: "Coupons",
              items_summary:
                order.label ||
                `CVS $${bought.offer} off × ${bought.qty}${note ? ` (${note})` : ""}`,
              cvs_label: order.label || `CVS $${bought.offer} off`,
              payment_method: "woolix_credits",
              buyer: "admin",
              balance_charged: 0,
              user_email: adminEmail,
            },
          };
        },
      ),
  );
});

app.get("/api/admin/config", (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  res.json(readStoreConfig());
});

app.put("/api/admin/config", (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const body = req.body || {};
  if (body.discount != null) {
    const d = Number(body.discount);
    if (!Number.isFinite(d) || d < 0 || d > 100) {
      res.status(400).json({ error: "Discount must be between 0 and 100." });
      return;
    }
    body.discount = d;
  }
  if (body.cvs != null) {
    try {
      body.cvs = normalizeCvsPurchasePatch(body.cvs);
    } catch (e) {
      res.status(400).json({ error: e.message });
      return;
    }
  }
  if (body.chevron != null) {
    try {
      body.chevron = normalizeChevronPurchasePatch(body.chevron);
    } catch (e) {
      res.status(400).json({ error: e.message });
      return;
    }
  }
  if (body.cfa != null) {
    try {
      body.cfa = normalizeCfaPurchasePatch(body.cfa);
    } catch (e) {
      res.status(400).json({ error: e.message });
      return;
    }
  }
  writeStoreConfig(body);
  res.json({ ok: true, config: readStoreConfig() });
});

app.post("/api/admin/verify", (req, res) => {
  if ((req.body?.password || "") === ADMIN_PASS) res.json({ ok: true });
  else res.status(401).json({ error: "Wrong password" });
});

app.use(
  express.static(__dirname, {
    index: "index.html",
    setHeaders(res, filePath) {
      if (filePath.endsWith(".html") || filePath.endsWith("admin.html"))
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      else if (/\.(css|svg|ico|woff2?)$/i.test(filePath))
        res.setHeader("Cache-Control", "public, max-age=86400");
    },
  })
);

app.listen(PORT, () => {
  console.log(`${SITE_NAME} → http://localhost:${PORT}`);
  console.log(`Admin   → http://localhost:${PORT}/admin.html (password in FOODRUN_ADMIN_PASS)`);
  if (!API_KEY) console.warn("Warning: FOODRUN_API_KEY not set — live API proxy disabled.");
  const BRAND_SYNC_INTERVAL_MS = Number(process.env.BRAND_SYNC_INTERVAL_MS);
  const syncEveryMs =
    Number.isFinite(BRAND_SYNC_INTERVAL_MS) && BRAND_SYNC_INTERVAL_MS >= 0
      ? BRAND_SYNC_INTERVAL_MS
      : 6 * 60 * 60 * 1000;

  const runBrandSync = async (reason = "boot") => {
    try {
      const meta = await syncBrandsFromWoolix();
      const newHint =
        meta.newSlugs?.length > 0 ? ` · new: ${meta.newSlugs.join(", ")}` : "";
      console.log(
        `Brand sync (${reason}): ${meta.brandCount} chains, ${meta.orderableCount ?? "?"} orderable, ${meta.offlineCount ?? "?"} offline (Woolix OpenAPI)${newHint}`
      );
    } catch (e) {
      console.warn("Brand sync skipped:", e.message);
    }
  };
  if (process.env.AUTO_SYNC_BRANDS !== "0") {
    void runBrandSync("boot");
    if (syncEveryMs > 0) setInterval(() => void runBrandSync("interval"), syncEveryMs);
  }
});