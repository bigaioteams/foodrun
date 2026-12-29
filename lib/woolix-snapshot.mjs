import fs from "fs";
import path from "path";
import { backupFileIfExists } from "./data-guard.mjs";

function filePath(dataDir) {
  return path.join(dataDir, "woolix-snapshot.json");
}

export function readWoolixSnapshot(dataDir) {
  try {
    const f = filePath(dataDir);
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
}

export function writeWoolixSnapshot(dataDir, patch) {
  if (!dataDir || patch?.credits_remaining == null && patch?.credit_remaining == null) return null;
  const rem = patch.credits_remaining ?? patch.credit_remaining;
  if (rem == null || rem === "") return null;
  const prev = readWoolixSnapshot(dataDir) || {};
  const next = {
    ...prev,
    credits_remaining: rem,
    updated_at: new Date().toISOString(),
    source: patch.source || prev.source || "order",
    job_id: patch.job_id || prev.job_id || null,
  };
  const dest = filePath(dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  backupFileIfExists(dest);
  const tmp = dest + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, dest);
  return next;
}