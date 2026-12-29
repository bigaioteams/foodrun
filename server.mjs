/**
 * FoodRun site server — static files + Woolix proxy + order log + admin API.
 * Set FOODRUN_API_KEY and FOODRUN_ADMIN_PASS in .env or environment.
 */
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { randomUUID } from "crypto";
import { syncBrandsFromWoolix, getMergedBrands, getSyncMeta } from "./lib/brand-sync.mjs";
import { finalizeCheckout, markPendingFromIpn, startNowpaymentsCheckout } from "./lib/crypto-checkout.mjs";
import { nowpaymentsConfigured, verifyIpnSignature } from "./lib/nowpayments.mjs";
import { getZipAvailability } from "./lib/zip-availability.mjs";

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

const DATA_DIR = path.join(__dirname, "data");
const ORDERS_FILE = path.join(DATA_DIR, "orders.json");
const STORE_CONFIG_FILE = path.join(DATA_DIR, "store-config.json");
const PORT = Number(process.env.PORT || 3000);
const API_BASE = (process.env.FOODRUN_API_BASE || "https://woolix.net").replace(/\/$/, "");
const API_KEY = process.env.FOODRUN_API_KEY || "";
const ADMIN_PASS = process.env.FOODRUN_ADMIN_PASS || "admin123";
const PUBLIC_ORIGIN = (process.env.FOODRUN_PUBLIC_URL || process.env.PUBLIC_URL || "").replace(/\/$/, "");

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(ORDERS_FILE)) fs.writeFileSync(ORDERS_FILE, "[]");
function defaultPayments() {
  return {
    messageFee: 1,
    crypto: {
      enabled: true,
      mode: nowpaymentsConfigured() ? "nowpayments" : "manual",
      payCurrency: "",
      label: process.env.FOODRUN_CRYPTO_LABEL || "USDT",
      network: process.env.FOODRUN_CRYPTO_NETWORK || "TRC20",
      address: process.env.FOODRUN_CRYPTO_ADDRESS || "",
    },
    message: {
      enabled: true,
      contactUrl: process.env.FOODRUN_CONTACT_URL || "https://t.me/",
      contactDisplay: process.env.FOODRUN_CONTACT_DISPLAY || "Message us",
    },
    processor: { enabled: false, provider: "" },
  };
}
function mergePayments(p) {
  const d = defaultPayments();
  const x = p && typeof p === "object" ? p : {};
  return {
    messageFee: Number(x.messageFee ?? d.messageFee) || 1,
    crypto: { ...d.crypto, ...(x.crypto || {}) },
    message: { ...d.message, ...(x.message || {}) },
    processor: { ...d.processor, ...(x.processor || {}) },
  };
}
if (!fs.existsSync(STORE_CONFIG_FILE)) {
  fs.writeFileSync(
    STORE_CONFIG_FILE,
    JSON.stringify({ discount: 50, overrides: {}, brands: [], payments: defaultPayments() }, null, 2)
  );
}

function readOrders() {
  try {
    return JSON.parse(fs.readFileSync(ORDERS_FILE, "utf8"));
  } catch {
    return [];
  }
}
function writeOrders(list) {
  fs.writeFileSync(ORDERS_FILE, JSON.stringify(list.slice(0, 10_000), null, 2));
}
function readStoreConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(STORE_CONFIG_FILE, "utf8"));
    c.payments = mergePayments(c.payments);
    return c;
  } catch {
    return { payments: defaultPayments() };
  }
}
function buildContactLink(contactUrl, text) {
  const url = String(contactUrl || "").trim();
  const body = encodeURIComponent(text);
  if (!url) return "";
  if (/t\.me/i.test(url)) {
    return `https://t.me/share/url?url=&text=${body}`;
  }
  if (url.startsWith("sms:")) {
    const base = url.split("?")[0];
    return `${base}?body=${body}`;
  }
  if (url.startsWith("mailto:")) {
    const base = url.includes("?") ? url : url + "?";
    const join = base.endsWith("?") || base.endsWith("&") ? "" : "&";
    return `${base}${join}subject=${encodeURIComponent("FoodRun order")}&body=${body}`;
  }
  if (url.includes("wa.me") || url.includes("whatsapp")) {
    return url + (url.includes("?") ? "&" : "?") + "text=" + body;
  }
  return url;
}
function writeStoreConfig(cfg) {
  fs.writeFileSync(STORE_CONFIG_FILE, JSON.stringify(cfg, null, 2));
}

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
  return { ...p, crypto };
}

async function placeWoolixOrder(payload) {
  if (!API_KEY) throw new Error("FOODRUN_API_KEY is not set on the server.");
  const upstream = await fetch(`${API_BASE}/food/api/v1/orders`, {
    method: "POST",
    headers: { Accept: "application/json", Authorization: `Bearer ${API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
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

const app = express();
app.use(express.json({ limit: "256kb" }));

/* ——— Woolix proxy (customers never see API key) ——— */
app.use("/api/proxy", async (req, res) => {
  if (!API_KEY) {
    res.status(503).json({ error: "FOODRUN_API_KEY is not set on the server." });
    return;
  }
  const sub = req.url.startsWith("/") ? req.url : "/" + req.url;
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
    if (ct.includes("application/json")) res.json(await upstream.json());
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
  res.json({ ok: true, proxy: !!API_KEY, nowpayments: nowpaymentsConfigured() });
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
    brands: getMergedBrands(c.brands || []),
  });
});

app.get("/api/zip/:zip", async (req, res) => {
  const zip = String(req.params.zip || "").trim();
  if (!API_KEY) {
    res.status(503).json({ error: "FOODRUN_API_KEY is not set on the server." });
    return;
  }
  try {
    const c = readStoreConfig();
    const slugs = getMergedBrands(c.brands || []).map((b) => b.slug);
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
  const woolixPayload = body.woolix_payload;
  if (!woolixPayload || typeof woolixPayload !== "object") {
    res.status(400).json({ error: "woolix_payload required" });
    return;
  }
  try {
    const result = await startNowpaymentsCheckout({
      dataDir: DATA_DIR,
      publicOrigin: requestOrigin(req),
      priceAmount,
      woolixPayload,
      meta: body.meta || {},
      payCurrency: body.pay_currency || cryptoCfg.payCurrency || "",
    });
    res.json(result);
  } catch (e) {
    res.status(502).json({ error: e.message || "Could not create crypto invoice" });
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
      placeWoolix: placeWoolixOrder,
    });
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
  if (orderId) markPendingFromIpn(DATA_DIR, orderId, paymentStatus, paymentId);
  if (orderId && (paymentStatus === "finished" || paymentStatus === "confirmed")) {
    try {
      await finalizeCheckout({ dataDir: DATA_DIR, checkoutId: orderId, placeWoolix: placeWoolixOrder });
    } catch (e) {
      console.warn("NOWPayments IPN finalize:", e.message);
    }
  }
  res.json({ ok: true });
});

app.get("/api/brands", (_req, res) => {
  const c = readStoreConfig();
  res.json(getMergedBrands(c.brands || []));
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

/* ——— Order log (customer site posts on confirm/fail) ——— */
app.post("/api/orders/log", (req, res) => {
  const body = req.body || {};
  if (!body.job_id) {
    res.status(400).json({ error: "job_id required" });
    return;
  }
  const entry = {
    id: randomUUID(),
    logged_at: new Date().toISOString(),
    job_id: String(body.job_id),
    status: body.status || "confirmed",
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
  };
  const list = readOrders();
  const ix = list.findIndex((o) => o.job_id === entry.job_id);
  if (ix >= 0) list[ix] = { ...list[ix], ...entry };
  else list.unshift(entry);
  writeOrders(list);
  res.json({ ok: true });
});

function newOrderRef() {
  return randomUUID().replace(/-/g, "").slice(0, 6).toLowerCase();
}

app.post("/api/orders/handoff", (req, res) => {
  const body = req.body || {};
  const woolixPayload =
    body.woolix_payload && typeof body.woolix_payload === "object" ? body.woolix_payload : null;
  const legacyCode = String(body.cart_code || "")
    .trim()
    .toLowerCase()
    .replace(/^gc-/i, "");
  let orderRef = "";
  let woolixCartCode = "";
  if (woolixPayload) {
    orderRef = newOrderRef();
  } else if (/^[a-z0-9]{6}$/.test(legacyCode)) {
    woolixCartCode = legacyCode;
  } else {
    res.status(400).json({ error: "Invalid order — rebuild your cart and try again." });
    return;
  }
  const cfg = readStoreConfig();
  const fee = Number(cfg.payments?.messageFee ?? 1) || 1;
  const total = body.customer_total != null ? String(body.customer_total) : "";
  const name = String(body.customer_name || "").trim();
  const text = woolixPayload
    ? [
        "FoodRun — please place this order",
        `Order ref: ${orderRef}`,
        name ? `Name: ${name}` : "",
        total ? `Total to collect: ${total} (includes $${fee.toFixed(2)} placement fee)` : `Placement fee: $${fee.toFixed(2)}`,
        body.brand_name || body.brand ? `Restaurant: ${body.brand_name || body.brand}` : "",
        body.store_name ? `Store: ${body.store_name}` : "",
        body.mode ? `Mode: ${body.mode}` : "",
        body.zip ? `ZIP: ${body.zip}` : "",
        body.items_summary ? `Items: ${body.items_summary}` : "",
        body.note ? `Note: ${body.note}` : "",
      ]
    : [
        "FoodRun — please place this cart",
        `Woolix cart code: ${woolixCartCode}`,
        name ? `Name: ${name}` : "",
        total ? `Total to collect: ${total} (includes $${fee.toFixed(2)} placement fee)` : `Placement fee: $${fee.toFixed(2)}`,
        body.brand_name || body.brand ? `Restaurant: ${body.brand_name || body.brand}` : "",
        body.store_name ? `Store: ${body.store_name}` : "",
        body.mode ? `Mode: ${body.mode}` : "",
        body.zip ? `ZIP: ${body.zip}` : "",
        body.items_summary ? `Items: ${body.items_summary}` : "",
        body.note ? `Note: ${body.note}` : "",
      ];
  const textJoined = text.filter(Boolean).join("\n");
  const entry = {
    id: randomUUID(),
    logged_at: new Date().toISOString(),
    job_id: "handoff-" + randomUUID().slice(0, 8),
    status: "pending_handoff",
    zip: body.zip || "",
    brand: body.brand || "",
    brand_name: body.brand_name || "",
    store_name: body.store_name || "",
    mode: body.mode || "",
    customer_name: name,
    order_ref: orderRef || woolixCartCode,
    total,
    subtotal: body.subtotal ?? "",
    items_summary: body.items_summary || "",
    payment_method: "message",
    cart_code: woolixCartCode,
    woolix_payload: woolixPayload,
    service_fee: fee,
    customer_total: total,
    error: "",
  };
  const list = readOrders();
  list.unshift(entry);
  writeOrders(list);
  const contactUrl = buildContactLink(cfg.payments?.message?.contactUrl, textJoined);
  res.json({
    ok: true,
    id: entry.id,
    order_ref: entry.order_ref,
    cart_code: woolixCartCode,
    contactUrl,
    contactDisplay: cfg.payments?.message?.contactDisplay || "Message us",
    messageText: textJoined,
    service_fee: fee,
  });
});

app.post("/api/admin/orders/:orderId/place", async (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const list = readOrders();
  const ix = list.findIndex((o) => o.id === req.params.orderId);
  if (ix < 0) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  const o = list[ix];
  if (!o.woolix_payload || typeof o.woolix_payload !== "object") {
    res.status(400).json({ error: "This order has no saved cart — use the Woolix cart code manually." });
    return;
  }
  try {
    const placed = await placeWoolixOrder(o.woolix_payload);
    list[ix] = {
      ...o,
      status: "queued",
      job_id: placed.job_id,
      woolix_payload: undefined,
    };
    writeOrders(list);
    res.json({ ok: true, job_id: placed.job_id });
  } catch (e) {
    list[ix] = { ...o, error: e.message || "Place failed" };
    writeOrders(list);
    res.status(502).json({ error: e.message || "Woolix order failed" });
  }
});

/* ——— Admin API ——— */
app.get("/api/admin/orders", (req, res) => {
  if (!adminOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const q = String(req.query.status || "").trim();
  let list = readOrders();
  if (q) list = list.filter((o) => o.status === q);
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
  res.json({
    total_orders: list.length,
    total_confirmed: confirmed.length,
    today_orders: todayList.length,
    today_confirmed: todayList.filter((o) => o.status === "confirmed").length,
    failed: list.filter((o) => o.status === "failed").length,
  });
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
  const cur = readStoreConfig();
  const next = { ...cur, ...req.body };
  if (req.body?.payments) next.payments = mergePayments({ ...cur.payments, ...req.body.payments });
  delete next.key;
  writeStoreConfig(next);
  res.json({ ok: true, config: next });
});

app.post("/api/admin/verify", (req, res) => {
  if ((req.body?.password || "") === ADMIN_PASS) res.json({ ok: true });
  else res.status(401).json({ error: "Wrong password" });
});

app.use(
  express.static(__dirname, {
    index: "index.html",
    setHeaders(res, filePath) {
      if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
      else if (/\.(css|svg|ico|woff2?)$/i.test(filePath))
        res.setHeader("Cache-Control", "public, max-age=86400");
    },
  })
);

app.listen(PORT, () => {
  console.log(`FoodRun → http://localhost:${PORT}`);
  console.log(`Admin   → http://localhost:${PORT}/admin.html (password in FOODRUN_ADMIN_PASS)`);
  if (!API_KEY) console.warn("Warning: FOODRUN_API_KEY not set — live API proxy disabled.");
  const runSync = async () => {
    try {
      const meta = await syncBrandsFromWoolix();
      console.log(`Brand sync: ${meta.brandCount} chains (from Woolix OpenAPI)`);
    } catch (e) {
      console.warn("Brand sync skipped:", e.message);
    }
  };
  if (process.env.AUTO_SYNC_BRANDS !== "0") void runSync();
});