/**
 * Quick admin + storefront rewards smoke (run with server on PORT).
 * Usage: node scripts/admin-rewards-smoke.mjs [baseUrl]
 */
import { readFileSync } from "fs";

const base = (process.argv[2] || "http://127.0.0.1:10000").replace(/\/$/, "");
const env = Object.fromEntries(
  readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i), l.slice(i + 1)];
    }),
);
const adminPass = env.FOODRUN_ADMIN_PASS || "";
const adminHdr = { "X-Admin-Password": adminPass, Accept: "application/json" };

async function get(path, hdr = {}) {
  const r = await fetch(`${base}${path}`, { headers: hdr });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* */
  }
  return { ok: r.ok, status: r.status, json, text: text.slice(0, 200) };
}

const steps = [
  ["health", () => get("/api/health")],
  ["cvs storefront", () => get("/api/cvs/offers")],
  ["chevron storefront", () => get("/api/chevron/offers")],
  ["cfa storefront", () => get("/api/cfa/rewards")],
  ["admin shop", () => get("/api/admin/shop", adminHdr)],
  ["admin cvs costs", () => get("/api/admin/cvs/offers", adminHdr)],
];

let failed = 0;
for (const [name, fn] of steps) {
  const r = await fn();
  const detail = r.json?.error || (r.json?.offers?.length != null ? `${r.json.offers.length} offers` : r.json?.cvs?.offers?.length != null ? `cvs ${r.json.cvs.offers.length}` : r.text);
  console.log(r.ok ? "OK" : "FAIL", name, r.status, detail);
  if (!r.ok) failed++;
}
process.exit(failed ? 1 : 0);