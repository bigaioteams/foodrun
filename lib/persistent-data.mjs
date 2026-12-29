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

function diskMountCoversDir(dir) {
  const target = path.resolve(String(dir || ""));
  if (!target) return false;
  try {
    const mounts = fs.readFileSync("/proc/mounts", "utf8");
    for (const line of mounts.split("\n")) {
      const parts = line.split(" ");
      const mountPoint = parts[1]?.replace(/\\040/g, " ");
      if (!mountPoint) continue;
      const mp = path.resolve(mountPoint);
      if (target === mp || target.startsWith(mp + path.sep)) return true;
    }
  } catch {
    /* not Linux / no proc */
  }
  return false;
}

export function persistenceStatus(activeDir) {
  const requested = process.env.FOODRUN_DATA_DIR || "";
  const onRender = !!(process.env.RENDER || process.env.RENDER_SERVICE_ID);
  const active = path.resolve(String(activeDir || requested || ""));
  const reqResolved = requested ? path.resolve(requested) : "";

  if (requested && active && active === reqResolved) {
    return { ok: true, mode: "disk", dataDir: active, onRender };
  }
  if (active && diskMountCoversDir(active)) {
    return {
      ok: true,
      mode: "disk",
      dataDir: active,
      onRender,
      note: "Persistent volume mounted at data directory",
    };
  }
  return {
    ok: false,
    mode: onRender ? "ephemeral_render" : "ephemeral_local",
    onRender,
    dataDir: active || "",
    requestedDir: requested || null,
    hint: requested
      ? `Disk not mounted at ${requested} — match disk mount path to FOODRUN_DATA_DIR (or mount at /opt/render/project/src/data)`
      : "Attach a Render disk at /opt/render/project/src/data or set FOODRUN_DATA_DIR to your mount path",
  };
}