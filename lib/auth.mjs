import crypto from "crypto";

const SESSION_DAYS = 30;

export function sessionSecret() {
  const s = process.env.FOODRUN_SESSION_SECRET?.trim();
  if (s) return s;
  const admin = process.env.FOODRUN_ADMIN_PASS || "admin123";
  return crypto.createHash("sha256").update(`foodrun-sessions:${admin}`).digest("hex");
}

export function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function signSessionToken(userId) {
  const exp = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  const payload = `${userId}.${exp}`;
  const sig = crypto.createHmac("sha256", sessionSecret()).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [userId, expStr, sig] = parts;
  const exp = Number(expStr);
  if (!userId || !Number.isFinite(exp) || Date.now() > exp) return null;
  const payload = `${userId}.${expStr}`;
  const expected = crypto.createHmac("sha256", sessionSecret()).update(payload).digest("hex");
  if (sig.length !== expected.length) return null;
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig, "utf8"), Buffer.from(expected, "utf8"))) return null;
  } catch {
    return null;
  }
  return { userId, exp };
}

export function sessionCookieHeader(token, secure) {
  const maxAge = SESSION_DAYS * 24 * 60 * 60;
  const flags = ["Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`];
  if (secure) flags.push("Secure");
  return `fr_session=${encodeURIComponent(token)}; ${flags.join("; ")}`;
}

export function clearSessionCookieHeader(secure) {
  const flags = ["Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secure) flags.push("Secure");
  return `fr_session=; ${flags.join("; ")}`;
}

export function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  const tryHash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  if (tryHash.length !== hash.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(tryHash, "utf8"), Buffer.from(hash, "utf8"));
  } catch {
    return false;
  }
}