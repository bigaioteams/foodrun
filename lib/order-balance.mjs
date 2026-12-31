import { creditBalance, findUserById, publicUser } from "./users.mjs";

const PRESERVE_IF_EMPTY = [
  "payment_method",
  "user_id",
  "user_email",
  "balance_charged",
  "refunded_at",
  "brand",
  "brand_name",
  "store_name",
  "customer_total",
  "crypto_checkout_id",
  "crypto_amount_usd",
  "crypto_provider",
  "nowpayments_payment_id",
  "nowpayments_invoice_id",
];

/** Merge client order updates without wiping pay-with-balance fields. */
const TERMINAL_STATUSES = new Set(["confirmed", "failed"]);

export function mergeOrderPatch(existing, patch) {
  const merged = { ...(existing || {}), ...(patch || {}) };
  const prevSt = String(existing?.status || "").toLowerCase();
  const nextSt = String(patch?.status || "").toLowerCase();
  if (TERMINAL_STATUSES.has(prevSt) && (nextSt === "queued" || nextSt === "placed"))
    merged.status = existing.status;
  for (const key of PRESERVE_IF_EMPTY) {
    const next = patch?.[key];
    const prev = existing?.[key];
    if ((next === "" || next == null) && prev != null && prev !== "") {
      merged[key] = prev;
      continue;
    }
    if (
      (key === "customer_total" || key === "balance_charged") &&
      parseMoneyUsd(next) <= 0 &&
      parseMoneyUsd(prev) > 0
    ) {
      merged[key] = prev;
    }
  }
  return merged;
}

export function parseMoneyUsd(s) {
  if (s == null || s === "") return NaN;
  if (typeof s === "number") return s;
  const n = Number(String(s).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : NaN;
}

export function resolveCustomerPaidUsd(order) {
  for (const candidate of [
    order?.customer_total,
    order?.balance_charged,
    order?.crypto_amount_usd,
    order?.total,
  ]) {
    const n = parseMoneyUsd(candidate);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return NaN;
}

export function chargedAmountForOrder(order) {
  const fromField = Number(order?.balance_charged);
  if (Number.isFinite(fromField) && fromField > 0) return fromField;
  const fromTotal = parseMoneyUsd(order?.customer_total);
  if (Number.isFinite(fromTotal) && fromTotal > 0) return fromTotal;
  return NaN;
}

export function refundBalanceForFailedJobInList(dataDir, list, jobId, patch = {}) {
  const ix = list.findIndex((o) => String(o.job_id) === String(jobId));
  if (ix < 0) return { list, refunded: false, reason: "order_not_found" };

  let order = list[ix];
  order = mergeOrderPatch(order, {
    ...patch,
    status: patch.status || "failed",
    job_id: String(jobId),
  });

  if (order.refunded_at) {
    list[ix] = order;
    return { list, refunded: false, reason: "already_refunded", order };
  }
  const isBalancePay =
    order.payment_method === "balance" ||
    (!!order.user_id && Number.isFinite(Number(order.balance_charged)) && Number(order.balance_charged) > 0);
  if (!isBalancePay || !order.user_id) {
    list[ix] = order;
    return { list, refunded: false, reason: "not_balance", order };
  }

  const amount = chargedAmountForOrder(order);
  if (!Number.isFinite(amount) || amount <= 0) {
    list[ix] = order;
    return { list, refunded: false, reason: "no_amount", order };
  }

  creditBalance(dataDir, order.user_id, amount, `Refund — order failed (${jobId})`);
  order = {
    ...order,
    refunded_at: new Date().toISOString(),
    refund_amount: amount,
    error: patch.error || order.error || "",
  };
  list[ix] = order;

  const fresh = publicUser(findUserById(dataDir, order.user_id));
  return {
    list,
    refunded: true,
    amount,
    balance: fresh?.balance ?? null,
    order,
  };
}