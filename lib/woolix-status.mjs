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
const ACTIVE = new Set(["queued", "queue", "pending", "processing", "placing", "submitted"]);

/** Map Woolix order payload to FoodRun customer status. */
export function normalizeWoolixStatus(body) {
  if (!body || typeof body !== "object") return "queued";
  const raw = String(body.status ?? "").trim().toLowerCase();
  if (!raw || raw === "dry_run") return "queued";
  if (CONFIRMED.has(raw)) return "confirmed";
  if (FAILED.has(raw)) return "failed";
  if (ACTIVE.has(raw)) {
    const err = body.error ?? body.message;
    if (err != null && String(err).trim() !== "") return "failed";
    return "queued";
  }
  if (body.error != null && String(body.error).trim() !== "") return "failed";
  return "queued";
}