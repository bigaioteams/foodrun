import fs from "fs";
import path from "path";

export function backupFileIfExists(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return false;
    const st = fs.statSync(filePath);
    if (st.size < 2) return false;
    fs.copyFileSync(filePath, `${filePath}.bak`);
    return true;
  } catch {
    return false;
  }
}

export function restoreFromBackupIfEmpty(filePath, isEmpty) {
  if (!isEmpty()) return false;
  const bak = `${filePath}.bak`;
  try {
    if (!fs.existsSync(bak)) return false;
    const raw = fs.readFileSync(bak, "utf8").trim();
    if (!raw || raw === "[]" || raw === "{}") return false;
    fs.copyFileSync(bak, filePath);
    return true;
  } catch {
    return false;
  }
}

/** Never allow config patch to wipe a non-empty customer_accounts mirror by accident. */
export function safeCustomerAccountsPatch(curAccounts, nextAccounts) {
  if (!Array.isArray(nextAccounts)) return undefined;
  const curLen = Array.isArray(curAccounts) ? curAccounts.length : 0;
  if (nextAccounts.length === 0 && curLen > 0) {
    console.warn("data-guard: blocked wiping customer_accounts (had", curLen, "rows)");
    return curAccounts;
  }
  return nextAccounts;
}