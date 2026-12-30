import fs from "fs";
import path from "path";

const PERSIST_FILES = [
  "users.json",
  "orders.json",
  "store-config.json",
  "pending-crypto.json",
  "zip-cache.json",
  "brands.json",
  "brands-sync.json",
  "woolix-offline.json",
];

/** Render attaches paid disks here in our Blueprint; Dashboard must match. */
export const RENDER_DISK_MOUNT_CANDIDATES = ["/var/data"];

export function hasMeaningfulContent(filePath) {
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

function isMountPoint(dir) {
  const target = path.resolve(String(dir || ""));
  if (!target) return false;
  try {
    const mounts = fs.readFileSync("/proc/mounts", "utf8");
    for (const line of mounts.split("\n")) {
      const parts = line.split(" ");
      const mountPoint = parts[1]?.replace(/\\040/g, " ");
      if (!mountPoint) continue;
      if (path.resolve(mountPoint) === target) return true;
    }
  } catch {
    /* not Linux */
  }
  return false;
}

/** Writable path where Render persistent disk is mounted (null if none). */
export function detectRenderDiskMount() {
  for (const candidate of RENDER_DISK_MOUNT_CANDIDATES) {
    const dir = path.resolve(candidate);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const test = path.join(dir, `.foodrun-write-${process.pid}`);
      fs.writeFileSync(test, "ok");
      fs.unlinkSync(test);
      if (isMountPoint(dir)) return dir;
    } catch {
      /* try next */
    }
  }
  return null;
}

/** One-time copy from bundled ./data when moving to FOODRUN_DATA_DIR on a fresh disk. */
export function migrateLegacyDataFiles(persistDir, legacyDir) {
  if (!persistDir || persistDir === legacyDir) return { migrated: [] };
  const migrated = [];
  for (const name of PERSIST_FILES) {
    const dest = path.join(persistDir, name);
    const src = path.join(legacyDir, name);
    // store-config holds admin discount — never replace an existing file from the deploy package.
    if (name === "store-config.json" && fs.existsSync(dest)) continue;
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
  const active = path.resolve(String(activeDir || requested || ""));
  const reqResolved = requested ? path.resolve(requested) : "";
  const renderDisk = onRender ? detectRenderDiskMount() : null;

  if (onRender && renderDisk) {
    const disk = path.resolve(renderDisk);
    if (active === disk) {
      return {
        ok: true,
        mode: "disk",
        dataDir: active,
        diskMount: disk,
        onRender,
      };
    }
    return {
      ok: false,
      mode: "misconfigured_render",
      onRender,
      dataDir: active,
      requestedDir: reqResolved || null,
      diskMount: disk,
      hint: `FOODRUN_DATA_DIR must be ${disk} (your paid disk mount). Currently writing to ${active}, which is wiped every deploy.`,
    };
  }

  if (active && isMountPoint(active)) {
    return {
      ok: true,
      mode: "disk",
      dataDir: active,
      onRender,
      note: "Data directory is a mount point",
    };
  }

  return {
    ok: false,
    mode: onRender ? "ephemeral_render" : "ephemeral_local",
    onRender,
    dataDir: active || "",
    requestedDir: reqResolved || null,
    diskMount: renderDisk,
    hint: onRender
      ? "Attach a Render disk at /var/data and set FOODRUN_DATA_DIR=/var/data"
      : "Set FOODRUN_DATA_DIR to a persistent directory",
  };
}