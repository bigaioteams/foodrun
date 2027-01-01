import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { hashPassword, verifyPassword } from "./auth.mjs";
import { backupFileIfExists, restoreFromBackupIfEmpty } from "./data-guard.mjs";

let cache = null;
let cacheKey = "";

export function clearUsersCache() {
  cache = null;
  cacheKey = "";
}
let onUsersChanged = null;

export function setUsersChangedHook(fn) {
  onUsersChanged = typeof fn === "function" ? fn : null;
}

function usersFile(dataDir) {
  return path.join(dataDir, "users.json");
}

function readAll(dataDir) {
  const key = path.resolve(dataDir);
  if (cache && cacheKey === key) return cache.map((u) => ({ ...u, ledger: [...(u.ledger || [])] }));
  const f = usersFile(dataDir);
  if (!fs.existsSync(f)) {
    cache = [];
    cacheKey = key;
    return [];
  }
  try {
    const list = JSON.parse(fs.readFileSync(f, "utf8"));
    cache = Array.isArray(list) ? list : [];
    cacheKey = key;
    return cache.map((u) => ({ ...u, ledger: [...(u.ledger || [])] }));
  } catch {
    cache = [];
    cacheKey = key;
    return [];
  }
}

function writeAll(dataDir, list) {
  const key = path.resolve(dataDir);
  const dest = usersFile(dataDir);
  if (Array.isArray(list) && list.length === 0 && fs.existsSync(dest)) {
    try {
      const raw = fs.readFileSync(dest, "utf8").trim();
      if (raw && raw !== "[]") {
        console.warn("data-guard: refused to wipe users.json with an empty list");
        return;
      }
    } catch {
      /* continue */
    }
  }
  cache = list.map((u) => ({ ...u, ledger: [...(u.ledger || [])] }));
  cacheKey = key;
  fs.mkdirSync(dataDir, { recursive: true });
  backupFileIfExists(dest);
  const tmp = dest + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(list.slice(0, 50_000), null, 2));
  fs.renameSync(tmp, dest);
  try {
    onUsersChanged?.();
  } catch (e) {
    console.warn("onUsersChanged:", e.message);
  }
}

/** Restore users.json from .bak if primary file is empty. */
export function restoreUsersFromBackup(dataDir) {
  const dest = usersFile(dataDir);
  return restoreFromBackupIfEmpty(dest, () => readAll(dataDir).length === 0);
}

/**
 * Merge store-config customer_accounts with users.json (never drop existing users).
 * If users.json is empty but config has accounts with password hashes, restore them.
 */
export function reconcileUsersWithConfig(dataDir, accounts) {
  if (!Array.isArray(accounts)) return { merged: 0, restored: 0 };
  const list = readAll(dataDir);
  const byEmail = new Map(list.map((u) => [u.email, u]));
  let merged = 0;
  for (const a of accounts) {
    if (!a?.email || !a.password_hash) continue;
    const e = normEmail(a.email);
    if (byEmail.has(e)) continue;
    byEmail.set(e, {
      ...a,
      email: e,
      ledger: Array.isArray(a.ledger) ? a.ledger : [],
    });
    merged++;
  }
  if (merged && list.length) {
    writeAll(dataDir, [...byEmail.values()]);
    return { merged, restored: 0 };
  }
  if (!list.length && accounts.length) {
    const valid = accounts.filter((a) => a?.email && a.password_hash);
    if (valid.length) {
      writeAll(
        dataDir,
        valid.map((a) => ({
          ...a,
          email: normEmail(a.email),
          ledger: Array.isArray(a.ledger) ? a.ledger : [],
        }))
      );
      return { merged: 0, restored: valid.length };
    }
  }
  return { merged: 0, restored: 0 };
}

/** @deprecated use reconcileUsersWithConfig */
export function hydrateUsersFromConfig(dataDir, accounts) {
  reconcileUsersWithConfig(dataDir, accounts);
}

export function exportUsersForConfig(dataDir) {
  return readAll(dataDir);
}

function normEmail(email) {
  return String(email || "")
    .trim()
    .toLowerCase();
}

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/;

export function normUsername(username) {
  return String(username || "")
    .trim()
    .toLowerCase()
    .replace(/^@+/, "");
}

export function isValidEmail(email) {
  const e = normEmail(email);
  return Boolean(e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
}

export function isValidUsername(username) {
  const u = normUsername(username);
  return Boolean(u && USERNAME_RE.test(u));
}

/** @param {string} login raw username or email */
export function parseLoginIdentifier(login) {
  const raw = String(login || "").trim();
  if (!raw) return { kind: null, email: "", username: "" };
  if (raw.includes("@")) {
    return { kind: "email", email: normEmail(raw), username: "" };
  }
  return { kind: "username", email: "", username: normUsername(raw) };
}

export function userDisplayName(u) {
  if (!u) return "";
  const nm = String(u.name || "").trim();
  if (nm) return nm;
  if (u.username) return String(u.username);
  if (u.email) return u.email.split("@")[0];
  return "Customer";
}

export function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    email: u.email || "",
    username: u.username || "",
    name: u.name || "",
    display_name: userDisplayName(u),
    balance: roundMoney(u.balance),
    created_at: u.created_at,
  };
}

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function findUserById(dataDir, id) {
  return readAll(dataDir).find((u) => u.id === id) || null;
}

export function findUserByEmail(dataDir, email) {
  const e = normEmail(email);
  if (!e) return null;
  return readAll(dataDir).find((u) => u.email === e) || null;
}

export function findUserByUsername(dataDir, username) {
  const u = normUsername(username);
  if (!u) return null;
  return readAll(dataDir).find((x) => x.username === u) || null;
}

export function findUserByLogin(dataDir, login) {
  const id = parseLoginIdentifier(login);
  if (id.kind === "email") return findUserByEmail(dataDir, id.email);
  if (id.kind === "username") return findUserByUsername(dataDir, id.username);
  return null;
}

export function createUser(dataDir, { login, email, username, password, name = "" }) {
  let e = email ? normEmail(email) : "";
  let u = username ? normUsername(username) : "";
  const fromLogin = parseLoginIdentifier(login);
  if (fromLogin.kind === "email" && !e) e = fromLogin.email;
  if (fromLogin.kind === "username" && !u) u = fromLogin.username;

  if (!e && !u) throw new Error("Enter a username or email.");
  if (e && !isValidEmail(e)) throw new Error("Enter a valid email.");
  if (u && !isValidUsername(u)) {
    throw new Error("Username must be 3–30 characters: letters, numbers, . _ -");
  }
  if (!password || String(password).length < 6) throw new Error("Password must be at least 6 characters.");
  if (e && findUserByEmail(dataDir, e)) throw new Error("An account with this email already exists.");
  if (u && findUserByUsername(dataDir, u)) throw new Error("That username is taken.");

  const row = {
    id: randomUUID(),
    email: e,
    username: u,
    name: String(name || "").trim().slice(0, 80),
    password_hash: hashPassword(password),
    balance: 0,
    ledger: [],
    created_at: new Date().toISOString(),
  };
  const list = readAll(dataDir);
  list.unshift(row);
  writeAll(dataDir, list);
  return row;
}

export function authenticateUser(dataDir, login, password) {
  const u = findUserByLogin(dataDir, login);
  if (!u || !verifyPassword(password, u.password_hash)) {
    throw new Error("Invalid username, email, or password.");
  }
  return u;
}

export function adjustBalance(dataDir, userId, delta, meta = {}) {
  const amount = roundMoney(delta);
  if (!Number.isFinite(amount) || amount === 0) throw new Error("Enter a non-zero amount.");
  const list = readAll(dataDir);
  const ix = list.findIndex((u) => u.id === userId);
  if (ix < 0) throw new Error("User not found.");
  const next = roundMoney((list[ix].balance || 0) + amount);
  if (next < 0) throw new Error("Balance cannot go below zero.");
  const entry = {
    at: new Date().toISOString(),
    delta: amount,
    balance_after: next,
    note: meta.note || "",
    by: meta.by || "admin",
  };
  list[ix] = {
    ...list[ix],
    balance: next,
    ledger: [entry, ...(list[ix].ledger || [])].slice(0, 200),
  };
  writeAll(dataDir, list);
  return list[ix];
}

export function deductBalance(dataDir, userId, amount, note = "Order payment") {
  return adjustBalance(dataDir, userId, -roundMoney(amount), { note, by: "order" });
}

export function creditBalance(dataDir, userId, amount, note = "Refund") {
  return adjustBalance(dataDir, userId, roundMoney(amount), { note, by: "system" });
}

export function listUsers(dataDir, { q = "", limit = 100 } = {}) {
  let list = readAll(dataDir);
  const needle = String(q || "").trim().toLowerCase();
  if (needle) {
    list = list.filter(
      (u) =>
        u.email.includes(needle) ||
        (u.username || "").includes(needle) ||
        (u.name || "").toLowerCase().includes(needle) ||
        u.id === needle
    );
  }
  return list.slice(0, Math.min(500, limit)).map(publicUser);
}

export function adminUserDetail(dataDir, userId) {
  const u = findUserById(dataDir, userId);
  if (!u) return null;
  return {
    ...publicUser(u),
    ledger: (u.ledger || []).slice(0, 50).map((e) => ({
      at: e.at,
      delta: e.delta,
      balance_after: e.balance_after,
      note: e.note || "",
      by: e.by || "",
    })),
  };
}