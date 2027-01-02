function cfaApiRoot(apiBase) {
  return `${String(apiBase || "").replace(/\/$/, "")}/cfa/api/v1`;
}

function authHeaders(apiKey, extra = {}) {
  return {
    Accept: "application/json",
    Authorization: `Bearer ${apiKey}`,
    ...extra,
  };
}

export async function fetchCfaStores(apiBase, apiKey, zip, limit = 8) {
  if (!apiKey) return { ok: false, error: "FOODRUN_API_KEY is not set on the server." };
  const z = String(zip || "").trim();
  if (!/^\d{5}$/.test(z)) return { ok: false, status: 400, error: "Enter a valid 5-digit ZIP." };
  try {
    const q = new URLSearchParams({ zip: z, limit: String(Math.min(20, Math.max(1, limit))) });
    const upstream = await fetch(`${cfaApiRoot(apiBase)}/stores?${q}`, {
      headers: authHeaders(apiKey),
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return {
        ok: false,
        status: upstream.status,
        error: data.error || data.message || `HTTP ${upstream.status}`,
        data,
      };
    }
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e.message || "Could not reach ordering service." };
  }
}

export async function fetchCfaRewards(apiBase, apiKey) {
  if (!apiKey) return { ok: false, error: "FOODRUN_API_KEY is not set on the server." };
  try {
    const upstream = await fetch(`${cfaApiRoot(apiBase)}/rewards`, { headers: authHeaders(apiKey) });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return {
        ok: false,
        status: upstream.status,
        error: data.error || data.message || `HTTP ${upstream.status}`,
        data,
      };
    }
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e.message || "Could not reach ordering service." };
  }
}

export async function fetchCfaOptions(apiBase, apiKey, { reward_name, location_number, daypart } = {}) {
  if (!apiKey) return { ok: false, error: "FOODRUN_API_KEY is not set on the server." };
  const reward = String(reward_name || "").trim();
  if (!reward) return { ok: false, status: 400, error: "reward_name required" };
  try {
    const q = new URLSearchParams({ reward_name: reward });
    if (location_number) q.set("location_number", String(location_number));
    if (daypart) q.set("daypart", String(daypart));
    const upstream = await fetch(`${cfaApiRoot(apiBase)}/options?${q}`, {
      headers: authHeaders(apiKey),
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return {
        ok: false,
        status: upstream.status,
        error: data.error || data.message || `HTTP ${upstream.status}`,
        data,
      };
    }
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e.message || "Could not load customization options." };
  }
}

export async function placeCfaWoolixOrder(apiBase, apiKey, body, idempotencyKey) {
  if (!apiKey) throw new Error("FOODRUN_API_KEY is not set on the server.");
  const headers = {
    ...authHeaders(apiKey),
    "Content-Type": "application/json",
  };
  if (idempotencyKey) headers["Idempotency-Key"] = String(idempotencyKey).slice(0, 64);
  const upstream = await fetch(`${cfaApiRoot(apiBase)}/orders`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const data = await upstream.json().catch(() => ({}));
  if (!upstream.ok) {
    const err = new Error(data.error || data.message || `Chick-fil-A HTTP ${upstream.status}`);
    err.code = data.code || data.error;
    err.status = upstream.status;
    throw err;
  }
  return data;
}

export async function fetchCfaWoolixOrder(apiBase, apiKey, orderId) {
  if (!apiKey) return { ok: false, error: "FOODRUN_API_KEY is not set on the server." };
  const id = String(orderId || "").trim();
  if (!id) return { ok: false, error: "order_id required" };
  try {
    const upstream = await fetch(`${cfaApiRoot(apiBase)}/orders/${encodeURIComponent(id)}`, {
      headers: authHeaders(apiKey),
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return {
        ok: false,
        status: upstream.status,
        error: data.error || data.message || `HTTP ${upstream.status}`,
        data,
      };
    }
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e.message || "Could not load order." };
  }
}

export async function streamCfaQrPng(apiBase, apiKey, orderId, res) {
  const id = String(orderId || "").trim();
  if (!id) return false;
  try {
    const upstream = await fetch(`${cfaApiRoot(apiBase)}/orders/${encodeURIComponent(id)}/qrcode.png`, {
      headers: authHeaders(apiKey, { Accept: "image/png" }),
    });
    if (!upstream.ok) return false;
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "private, max-age=300");
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.send(buf);
    return true;
  } catch {
    return false;
  }
}