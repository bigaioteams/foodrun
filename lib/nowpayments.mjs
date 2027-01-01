import crypto from "crypto";
import { SITE_NAME } from "./site-brand.mjs";

const API = "https://api.nowpayments.io/v1";

export function nowpaymentsConfigured() {
  return Boolean(process.env.NOWPAYMENTS_API_KEY?.trim());
}

function apiKey() {
  const k = process.env.NOWPAYMENTS_API_KEY?.trim();
  if (!k) throw new Error("NOWPayments is not configured on the server.");
  return k;
}

export function sortIpnPayload(obj) {
  if (obj === null || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(sortIpnPayload);
  return Object.keys(obj)
    .sort()
    .reduce((acc, key) => {
      acc[key] = sortIpnPayload(obj[key]);
      return acc;
    }, {});
}

export function verifyIpnSignature(body, signatureHeader) {
  const secret = process.env.NOWPAYMENTS_IPN_SECRET?.trim();
  if (!secret || !signatureHeader) return false;
  const hmac = crypto.createHmac("sha512", secret);
  hmac.update(JSON.stringify(sortIpnPayload(body)));
  const expected = hmac.digest("hex");
  const sig = String(signatureHeader).toLowerCase().trim();
  if (expected.length !== sig.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(sig, "utf8"));
  } catch {
    return false;
  }
}

/** @param {Record<string, unknown>} opts */
export async function createInvoice(opts) {
  const body = {
    price_amount: Number(opts.priceAmount),
    price_currency: "usd",
    order_id: String(opts.orderId),
    order_description: String(opts.orderDescription || `${SITE_NAME} order`).slice(0, 200),
    success_url: opts.successUrl,
    cancel_url: opts.cancelUrl,
    ipn_callback_url: opts.ipnCallbackUrl,
    is_fixed_rate: true,
    is_fee_paid_by_user: false,
  };
  if (opts.payCurrency) body.pay_currency = String(opts.payCurrency);

  const r = await fetch(`${API}/invoice`, {
    method: "POST",
    headers: { "x-api-key": apiKey(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = data.message || data.error || JSON.stringify(data);
    throw new Error(typeof msg === "string" ? msg : "NOWPayments invoice failed");
  }
  return data;
}

export async function getPaymentById(paymentId) {
  const r = await fetch(`${API}/payment/${encodeURIComponent(paymentId)}`, {
    headers: { "x-api-key": apiKey() },
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.message || "Could not load payment status");
  return data;
}

export async function getPaymentByOrderId(orderId) {
  const r = await fetch(`${API}/payment/?order_id=${encodeURIComponent(orderId)}`, {
    headers: { "x-api-key": apiKey() },
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.message || "Could not load payment status");
  if (Array.isArray(data)) return data[0] || null;
  return data;
}

export function isPaidStatus(status) {
  const s = String(status || "").toLowerCase();
  return s === "finished" || s === "confirmed";
}

/** Admin confirm: accept in-flight NP states when the customer has clearly paid. */
export function isAdminPayableStatus(status) {
  const s = String(status || "").toLowerCase();
  if (isPaidStatus(s)) return true;
  return s === "partially_paid" || s === "sending" || s === "confirming";
}