import { isPlacedFoodStatus } from "./woolix-status.mjs";

export { isPlacedFoodStatus };

/** Human label for admin/customer UI (never show raw "queued" when already placed). */
export function foodStatusDisplayLabel(status, order = {}) {
  const st = String(status || "").toLowerCase();
  const np = String(order.crypto_payment_status || "").toLowerCase();
  const npPaid = np === "finished" || np === "confirmed";
  if (isPlacedFoodStatus(st, order)) {
    if (order.payment_method === "crypto" && npPaid) return "Paid · placed";
    return "Placed";
  }
  if (st === "crypto_paid" || (st === "awaiting_crypto" && npPaid)) return "Paid · placing";
  if (st === "awaiting_crypto") return "Awaiting crypto";
  if (st === "confirmed") return "Confirmed";
  if (st === "failed") return "Failed";
  if (st === "queued") return "Placing";
  return status || "—";
}