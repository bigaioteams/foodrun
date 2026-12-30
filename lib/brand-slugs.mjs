/** Woolix accepts many aliases; one canonical slug per chain for offline + merge. */
export const ALIAS_TO_CANONICAL = {
  sevennow: "7now",
  fiveguys: "fg",
  redrobin: "rr",
  tropicalsmoothie: "tsc",
  peetscoffee: "peets",
  peet: "peets",
  mendocinofarms: "mendocino",
  mendo: "mendocino",
  wingstop: "ws",
  carlsjr: "cj",
  smoothieking: "sk",
  chili: "chilis",
  chilisgrill: "chilis",
  mellow: "mellowmushroom",
  denny: "dennys",
  applebee: "applebees",
  applebeesgrill: "applebees",
  bonefish: "bonefishgrill",
  cooper: "coopershawk",
  chw: "coopershawk",
  fleming: "flemings",
  flemingssteakhouse: "flemings",
  pilotflyingj: "pilot",
  flyingj: "pilot",
  dnb: "daveandbusters",
  davebusters: "daveandbusters",
  carrabba: "carrabbas",
  carrabbasitalian: "carrabbas",
  outbacksteakhouse: "outback",
  tgi: "tgifridays",
  fridays: "tgifridays",
  pfchang: "pfchangs",
  pf: "pfchangs",
  californiapizzakitchen: "cpk",
};

export function canonicalBrandSlug(slug) {
  const s = String(slug || "").toLowerCase();
  return ALIAS_TO_CANONICAL[s] || s;
}

export function normBrandKey(slug) {
  return canonicalBrandSlug(slug).replace(/[^a-z0-9]/g, "");
}