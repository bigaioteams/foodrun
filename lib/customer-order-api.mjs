import { woolixCreditsFromBody } from "./order-woolix-meta.mjs";

/** Strip supplier/backend fields from order rows returned to the storefront. */
export function publicLoggedOrder(order) {
  if (!order || typeof order !== "object") return order;
  const o = { ...order };
  delete o.credits_used;
  delete o.credits_remaining;
  delete o.woolix_cvs_order_id;
  if (o.job_id) o.job_id = String(o.job_id);
  return o;
}

function sanitizeCustomerError(msg) {
  const s = String(msg || "").trim();
  if (!s) return "";
  if (/woolix/i.test(s)) return "The order could not be completed. Contact support if you were charged.";
  return s;
}

/** Storefront API errors — never expose upstream supplier names. */
export function customerFacingMessage(message, fallback = "Something went wrong. Try again.") {
  const s = sanitizeCustomerError(message);
  return s || fallback;
}

/**
 * Food order status JSON for customers — no Woolix payload or credit fields.
 */
export function foodOrderStatusForCustomer({ jobId, status, order, woolixBody }) {
  const body = woolixBody && typeof woolixBody === "object" ? woolixBody : {};
  const receipt = body.receipt && typeof body.receipt === "object" ? body.receipt : {};
  const err = sanitizeCustomerError(body.error || body.message);
  const credits = woolixCreditsFromBody(body);
  return {
    ok: true,
    job_id: jobId,
    status,
    receipt_ready: status === "confirmed",
    order: publicLoggedOrder(order),
    receipt,
    ...(credits != null ? { credit_used: credits } : {}),
  };
}

export function foodOrderErrorForCustomer(message, extra = {}) {
  return {
    ok: false,
    error: sanitizeCustomerError(message) || "Could not load order status",
    ...extra,
  };
}