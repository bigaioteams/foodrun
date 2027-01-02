import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import {
  createInvoice,
  getPaymentById,
  getPaymentByOrderId,
  isAdminPayableStatus,
  isPaidStatus,
  nowpaymentsConfigured,
} from "./nowpayments.mjs";
import { SITE_NAME } from "./site-brand.mjs";

const PENDING_FILE = (dataDir) => path.join(dataDir, "pending-crypto.json");

export function readPending(dataDir) {
  const f = PENDING_FILE(dataDir);
  if (!fs.existsSync(f)) return [];
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return [];
  }
}

export function writePending(dataDir, list) {
  fs.writeFileSync(PENDING_FILE(dataDir), JSON.stringify(list.slice(0, 2000), null, 2));
}

export function findPending(dataDir, id) {
  return readPending(dataDir).find((p) => p.id === id);
}

export function findPendingByJobId(dataDir, jobId) {
  const jid = String(jobId || "");
  if (!jid) return null;
  return readPending(dataDir).find((p) => String(p.job_id) === jid) || null;
}

export function cryptoRefundSnapshot(pending) {
  if (!pending) return null;
  const meta = pending.meta && typeof pending.meta === "object" ? pending.meta : {};
  return {
    crypto_checkout_id: pending.id,
    crypto_amount_usd: pending.price_amount,
    crypto_provider: "nowpayments",
    nowpayments_payment_id: pending.nowpayments_payment_id || "",
    nowpayments_invoice_id: pending.invoice_id || "",
    crypto_payment_status: pending.payment_status || pending.status || "",
  };
}

export function upsertPending(dataDir, row) {
  const list = readPending(dataDir);
  const ix = list.findIndex((p) => p.id === row.id);
  if (ix >= 0) list[ix] = { ...list[ix], ...row };
  else list.unshift(row);
  writePending(dataDir, list);
  return row;
}

/**
 * @param {object} ctx
 * @param {string} ctx.dataDir
 * @param {string} ctx.publicOrigin
 * @param {number} ctx.priceAmount
 * @param {object} ctx.woolixPayload
 * @param {object} ctx.meta
 * @param {string} [ctx.payCurrency]
 * @param {string} [ctx.userId]
 * @param {string} [ctx.userEmail]
 */
export async function startNowpaymentsCheckout(ctx) {
  if (!nowpaymentsConfigured()) throw new Error("NOWPayments is not set up on the server.");
  const amount = Number(ctx.priceAmount);
  if (!Number.isFinite(amount) || amount < 0.5) throw new Error("Invalid order total for crypto payment.");

  const id = randomUUID();
  const origin = ctx.publicOrigin.replace(/\/$/, "");
  const description = [
    ctx.meta?.brand_name || ctx.meta?.brand || SITE_NAME,
    ctx.meta?.store_name,
    ctx.meta?.customer_name,
  ]
    .filter(Boolean)
    .join(" · ");

  const invoice = await createInvoice({
    priceAmount: amount,
    orderId: id,
    orderDescription: description,
    successUrl: `${origin}/?np_checkout=${encodeURIComponent(id)}`,
    cancelUrl: `${origin}/?np_cancel=1`,
    ipnCallbackUrl: `${origin}/api/payments/nowpayments/ipn`,
    payCurrency: ctx.payCurrency || undefined,
  });

  const row = {
    id,
    created_at: new Date().toISOString(),
    status: "awaiting_payment",
    price_amount: amount,
    invoice_id: invoice.id != null ? String(invoice.id) : "",
    invoice_url: invoice.invoice_url || "",
    woolix_payload: ctx.woolixPayload ?? null,
    rewards_payload: ctx.rewardsPayload ?? null,
    meta: {
      ...(ctx.meta || {}),
      user_id: ctx.userId || ctx.meta?.user_id || "",
      user_email: ctx.userEmail || ctx.meta?.user_email || "",
    },
    user_id: ctx.userId || ctx.meta?.user_id || "",
    user_email: ctx.userEmail || ctx.meta?.user_email || "",
    job_id: null,
    payment_status: null,
  };
  upsertPending(ctx.dataDir, row);
  return { checkoutId: id, invoiceUrl: row.invoice_url, invoiceId: row.invoice_id };
}

/** Poll NOWPayments and update the pending row. */
export async function syncPendingPaymentFromProvider(dataDir, checkoutId) {
  const id = String(checkoutId || "").trim();
  let p = findPending(dataDir, id);
  if (!p) return { ok: false, error: "Checkout not found", pending: null, paid: false };

  let remote = null;
  let fetchError = null;
  try {
    if (p.nowpayments_payment_id) remote = await getPaymentById(p.nowpayments_payment_id);
    else remote = await getPaymentByOrderId(p.id);
  } catch (e) {
    fetchError = e.message || "Could not reach NOWPayments";
  }

  if (remote?.payment_status) {
    markPendingFromIpn(
      dataDir,
      id,
      remote.payment_status,
      remote.payment_id != null ? String(remote.payment_id) : "",
    );
    p = findPending(dataDir, id);
  }

  const remoteStatus = remote?.payment_status || p?.payment_status || null;
  return {
    ok: true,
    pending: p,
    remote_status: remoteStatus,
    fetch_error: fetchError,
    paid: isPaidStatus(remoteStatus),
    admin_payable: isAdminPayableStatus(remoteStatus),
  };
}

export function markPendingFromIpn(dataDir, orderId, paymentStatus, paymentId) {
  const p = findPending(dataDir, orderId);
  if (!p) return null;
  const next = {
    ...p,
    payment_status: paymentStatus,
    nowpayments_payment_id: paymentId || p.nowpayments_payment_id,
  };
  if (isPaidStatus(paymentStatus)) next.status = "paid";
  upsertPending(dataDir, next);
  return next;
}

/**
 * @param {object} ctx
 * @param {string} ctx.dataDir
 * @param {string} ctx.checkoutId
 * @param {(payload: object) => Promise<{ job_id: string }>} ctx.placeWoolix
 */
export async function finalizeCheckout(ctx) {
  let p = findPending(ctx.dataDir, ctx.checkoutId);
  if (!p) throw new Error("Checkout session not found or expired.");

  if (p.job_id) {
    return { ok: true, status: "placed", job_id: p.job_id };
  }

  if (!isPaidStatus(p.payment_status)) {
    try {
      let remote = null;
      if (p.nowpayments_payment_id) remote = await getPaymentById(p.nowpayments_payment_id);
      else remote = await getPaymentByOrderId(p.id);
      if (remote?.payment_status) {
        p.payment_status = remote.payment_status;
        if (remote.payment_id != null) p.nowpayments_payment_id = String(remote.payment_id);
        if (isPaidStatus(remote.payment_status)) p.status = "paid";
        upsertPending(ctx.dataDir, p);
      }
    } catch {
      /* ignore */
    }
  }

  if (p.status !== "paid" && !isPaidStatus(p.payment_status)) {
    return {
      ok: false,
      status: "awaiting_payment",
      message: "Payment not confirmed yet. Wait a moment and try again.",
      payment_status: p.payment_status || "",
      checkout_id: p.id,
    };
  }

  const placed = await ctx.placeOrder(p);
  p = { ...p, status: "placed", job_id: placed.job_id };
  upsertPending(ctx.dataDir, p);
  const snap = cryptoRefundSnapshot(p);
  return {
    ok: true,
    status: "placed",
    job_id: placed.job_id,
    checkout_id: p.id,
    price_amount: p.price_amount,
    invoice_id: p.invoice_id || "",
    nowpayments_payment_id: p.nowpayments_payment_id || "",
    payment_status: p.payment_status || "",
    customer_name: metaCustomerName(p),
    meta: p.meta || {},
    coupons: placed.coupons || null,
    rewards_kind: placed.rewards_kind || p.rewards_payload?.kind || null,
    job_ids: placed.job_ids || null,
    ...snap,
  };
}

function metaCustomerName(p) {
  const m = p?.meta;
  return m && typeof m === "object" ? String(m.customer_name || "").trim() : "";
}