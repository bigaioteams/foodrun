/** Vercel serverless proxy — keeps FOODRUN_API_KEY off the client. */
export default async function handler(req, res) {
  const key = process.env.FOODRUN_API_KEY;
  const base = (process.env.FOODRUN_API_BASE || "https://woolix.net").replace(/\/$/, "");

  if (!key) {
    res.status(503).json({ error: "FOODRUN_API_KEY is not configured on the server." });
    return;
  }

  const segments = req.query.path;
  const pathPart = Array.isArray(segments) ? segments.join("/") : segments || "";
  const q = req.url?.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
  const url = `${base}/${pathPart}${q}`;

  const headers = { Accept: "application/json" };
  if (req.headers["content-type"]) headers["Content-Type"] = req.headers["content-type"];
  headers.Authorization = `Bearer ${key}`;

  let body;
  if (req.method !== "GET" && req.method !== "HEAD") {
    body = typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {});
  }

  try {
    const upstream = await fetch(url, { method: req.method, headers, body });
    const ct = upstream.headers.get("content-type") || "";
    res.status(upstream.status);
    if (ct.includes("application/json")) {
      const data = await upstream.json();
      res.json(data);
    } else {
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (ct) res.setHeader("Content-Type", ct);
      res.send(buf);
    }
  } catch (e) {
    res.status(502).json({ error: e.message || "Upstream request failed" });
  }
}