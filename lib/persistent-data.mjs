import fs from "fs";
import path from "path";

const PERSIST_FILES = ["users.json", "orders.json", "store-config.json", "pending-crypto.json", "zip-cache.json"];

function hasMeaningfulContent(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (st.size < 3) return false;
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw || raw === "[]" || raw === "{}") return false;
    return true;
  } catch {
    return false;
  }
}

/** One-time copy from bundled ./data when moving to FOODRUN_DATA_DIR on a fresh disk. */
export function migrateLegacyDataFiles(persistDir, legacyDir) {
  if (!persistDir || persistDir === legacyDir) return { migrated: [] };
  const migrated = [];
  for (const name of PERSIST_FILES) {
    const dest = path.join(persistDir, name);
    const src = path.join(legacyDir, name);
    if (fs.existsSync(dest) && hasMeaningfulContent(dest)) continue;
    if (!fs.existsSync(src) || !hasMeaningfulContent(src)) continue;
    try {
      fs.copyFileSync(src, dest);
      migrated.push(name);
    } catch (e) {
      console.warn("migrateLegacyDataFiles:", name, e.message);
    }
  }
  return { migrated };
}

export function tryEnsurePersistentDataDir(dataDir, { legacyDir } = {}) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
  } catch (e) {
  return { ok: false, error: e };
  }

  if (legacyDir) {
    const { migrated } = migrateLegacyDataFiles(dataDir, legacyDir);
    if (migrated.length) {
      console.log(`Migrated into persistent data dir: ${migrated.join(", ")}`);
    }
  }

  if (!fs.existsSync(path.join(dataDir, "orders.json"))) {
    fs.writeFileSync(path.join(dataDir, "orders.json"), "[]");
  }
  if (!fs.existsSync(path.join(dataDir, "users.json"))) {
    fs.writeFileSync(path.join(dataDir, "users.json"), "[]");
  }
  return { ok: true };
}

export function ensurePersistentDataDir(dataDir, opts) {
  const r = tryEnsurePersistentDataDir(dataDir, opts);
  if (!r.ok) throw r.error;
}

export function persistenceStatus(activeDir) {
  const requested = process.env.FOODRUN_DATA_DIR || "";
  const onRender = !!(process.env.RENDER || process.env.RENDER_SERVICE_ID);
  const active = activeDir || requested;
  const usingRequested =
    requested && active && path.resolve(String(active)) === path.resolve(requested);
  if (usingRequested) {
    return {
      ok: true,
      mode: "disk",
      dataDir: requested,
      onRender,
    };
  }
  return {
    ok: false,
    mode: onRender ? "ephemeral_render" : "ephemeral_local",
    onRender,
    dataDir: active || "",
    requestedDir: requested || null,
    hint: requested
      ? `Disk not mounted at ${requested} — Render Dashboard → Disks → Add 1GB disk with mount path ${requested}`
      : "Attach a Render persistent disk (Starter plan+) at /var/data and set FOODRUN_DATA_DIR=/var/data",
  };
}