const CONFIRMED = new Set(["confirmed", "complete", "completed", "success", "succeeded"]);
const FAILED = new Set([
  "failed",
  "failure",
  "error",
  "cancelled",
  "canceled",
  "rejected",
  "declined",
  "timeout",
  "timed_out",
  "expired",
  "aborted",
]);
const ACTIVE = new Set(["queued", "queue", "q", "pending", "processing", "placing", "submitted", "placed"]);

/** Map Woolix order payload to AioGrub customer status. */
export function normalizeWoolixStatus(body) {
  if (!body || typeof body !== "object") return "placed";
  const raw = String(body.status ?? "").trim().toLowerCase();
  if (!raw || raw === "dry_run") return "placed";
  if (CONFIRMED.has(raw)) return "confirmed";
  if (FAILED.has(raw)) return "failed";
  if (ACTIVE.has(raw)) {
    const err = body.error ?? body.message;
    if (err != null && String(err).trim() !== "") return "failed";
    return "placed";
  }
  if (body.error != null && String(body.error).trim() !== "") return "failed";
  return "placed";
}

/** True when the restaurant order was submitted and we're waiting on confirmation. */
export function isPlacedFoodStatus(status, order = null) {
  const st = String(status || "").toLowerCase();
  if (st === "placed") return true;
  if (st === "queued" && order && typeof order === "object") return Boolean(order.job_id);
  return false;
}