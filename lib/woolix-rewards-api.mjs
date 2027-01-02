function apiRoot(apiBase, segment) {
  return `${String(apiBase || "").replace(/\/$/, "")}/${segment}/api/v1`;
}

export async function fetchRewardsOffersUpstream(apiBase, apiKey, segment) {
  if (!apiKey) return { ok: false, error: "FOODRUN_API_KEY is not set on the server." };
  try {
    const upstream = await fetch(`${apiRoot(apiBase, segment)}/offers`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` },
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

export async function placeRewardsWoolixOrder(
  apiBase,
  apiKey,
  segment,
  offer,
  qty,
  idempotencyKey,
  opts = {},
) {
  const headers = {
    Accept: "application/json",
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
  if (idempotencyKey) headers["Idempotency-Key"] = String(idempotencyKey).slice(0, 64);
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 180_000;
  const upstream = await fetch(`${apiRoot(apiBase, segment)}/orders`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      offer: segment === "cvs" && Number.isFinite(Number(offer)) ? Number(offer) : offer,
      qty: Math.max(1, Math.floor(Number(qty) || 1)),
      submit: true,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await upstream.json().catch(() => ({}));
  if (!upstream.ok) {
    const err = new Error(data.error || data.message || `Woolix ${segment} HTTP ${upstream.status}`);
    err.code = data.code || data.error;
    err.status = upstream.status;
    throw err;
  }
  return data;
}

export async function fetchRewardsWoolixOrderById(apiBase, apiKey, segment, orderId) {
  if (!apiKey) return { ok: false, error: "FOODRUN_API_KEY is not set on the server." };
  const id = String(orderId || "").trim();
  if (!id) return { ok: false, error: "order_id required" };
  try {
    const upstream = await fetch(`${apiRoot(apiBase, segment)}/orders/${encodeURIComponent(id)}`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` },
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