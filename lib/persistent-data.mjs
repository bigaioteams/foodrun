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

export function ensurePersistentDataDir(dataDir, { legacyDir } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });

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
}

export function persistenceStatus() {
  const dataDir = process.env.FOODRUN_DATA_DIR || "";
  const onRender = !!(process.env.RENDER || process.env.RENDER_SERVICE_ID);
  if (dataDir) {
    return {
      ok: true,
      mode: "disk",
      dataDir,
      onRender,
    };
  }
  return {
    ok: false,
    mode: onRender ? "ephemeral_render" : "ephemeral_local",
    onRender,
    hint: "Attach a Render persistent disk (Starter plan+) at /var/data and set FOODRUN_DATA_DIR=/var/data",
  };
}