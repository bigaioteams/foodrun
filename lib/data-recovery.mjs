import fs from "fs";
import path from "path";
import { backupFileIfExists, restoreFromBackupIfEmpty } from "./data-guard.mjs";
import { hasMeaningfulContent, RENDER_DISK_MOUNT_CANDIDATES } from "./persistent-data.mjs";

/** Wrong paths that looked persistent but were wiped on deploy — merge into active dir if empty. */
export const KNOWN_DATA_DIRS = [...RENDER_DISK_MOUNT_CANDIDATES, "/opt/render/project/src/data"];

function parseUsersFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw || raw === "[]") return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function parseConfigAccounts(filePath) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const c = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(c?.customer_accounts) ? c.customer_accounts : [];
  } catch {
    return [];
  }
}

function pickBestUsers(sources) {
  let best = [];
  for (const rows of sources) {
    if (rows.length > best.length) best = rows;
  }
  return best;
}

/**
 * If active data dir has no users, copy from another known mount or legacy ./data.
 * Returns { imported, from }.
 */
export function recoverUsersFromAlternateDirs(activeDir, { legacyDir } = {}) {
  const active = path.resolve(activeDir);
  const activeUsers = path.join(active, "users.json");
  const current = parseUsersFile(activeUsers);
  if (current.length > 0) return { imported: 0, from: null };

  restoreFromBackupIfEmpty(activeUsers, () => parseUsersFile(activeUsers).length === 0);
  if (parseUsersFile(activeUsers).length > 0) {
    return { imported: parseUsersFile(activeUsers).length, from: "users.json.bak" };
  }

  const candidates = new Set(
    [...KNOWN_DATA_DIRS, legacyDir].filter(Boolean).map((d) => path.resolve(String(d)))
  );
  candidates.delete(active);

  const bundles = [];
  for (const dir of candidates) {
    bundles.push(parseUsersFile(path.join(dir, "users.json")));
    bundles.push(parseUsersFile(path.join(dir, "users.json.bak")));
    const fromCfg = parseConfigAccounts(path.join(dir, "store-config.json"));
    if (fromCfg.length) bundles.push(fromCfg.filter((a) => a?.email && a.password_hash));
    const fromCfgBak = parseConfigAccounts(path.join(dir, "store-config.json.bak"));
    if (fromCfgBak.length) bundles.push(fromCfgBak.filter((a) => a?.email && a.password_hash));
  }

  const best = pickBestUsers(bundles);
  if (!best.length) return { imported: 0, from: null };

  fs.mkdirSync(active, { recursive: true });
  backupFileIfExists(activeUsers);
  const tmp = activeUsers + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(best, null, 2));
  fs.renameSync(tmp, activeUsers);

  const activeCfg = path.join(active, "store-config.json");
  const cfgAccounts = parseConfigAccounts(activeCfg);
  if (cfgAccounts.length < best.length) {
    try {
      const cfg = fs.existsSync(activeCfg)
        ? JSON.parse(fs.readFileSync(activeCfg, "utf8"))
        : {};
      cfg.customer_accounts = best;
      const tmpCfg = activeCfg + ".tmp";
      fs.writeFileSync(tmpCfg, JSON.stringify(cfg, null, 2));
      fs.renameSync(tmpCfg, activeCfg);
    } catch (e) {
      console.warn("recoverUsersFromAlternateDirs: config mirror:", e.message);
    }
  }

  console.log(`Recovered ${best.length} customer account(s) into ${active}`);
  return { imported: best.length, from: "alternate_data_dir" };
}

/** Pull store-config (discount, payments) from old data paths if missing on the active disk. */
export function recoverStoreConfigFromAlternateDirs(activeDir, { legacyDir } = {}) {
  const active = path.resolve(activeDir);
  const dest = path.join(active, "store-config.json");
  if (fs.existsSync(dest) && hasMeaningfulContent(dest)) {
    return { recovered: false };
  }
  restoreFromBackupIfEmpty(dest, () => !hasMeaningfulContent(dest));
  if (fs.existsSync(dest) && hasMeaningfulContent(dest)) {
    return { recovered: true, from: "store-config.json.bak" };
  }
  const candidates = new Set(
    [...KNOWN_DATA_DIRS, legacyDir].filter(Boolean).map((d) => path.resolve(String(d)))
  );
  candidates.delete(active);
  for (const dir of candidates) {
    for (const name of ["store-config.json", "store-config.json.bak"]) {
      const src = path.join(dir, name);
      if (!hasMeaningfulContent(src)) continue;
      fs.mkdirSync(active, { recursive: true });
      backupFileIfExists(dest);
      fs.copyFileSync(src, dest);
      console.log(`Recovered store-config from ${src}`);
      return { recovered: true, from: src };
    }
  }
  return { recovered: false };
}