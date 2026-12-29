import { BASE_DEFAULT, BRANDS_BUILTIN, DEMO_STORES, DEMO_MENU } from "./constants.js";

/** @type {Record<string, unknown>} */
let FR_CFG = {};

const API_PREFIX = import.meta.env.VITE_API_BASE ?? "/api";
const DIRECT_MODE = /^https?:\/\//i.test(API_PREFIX);

export const BRANDS = [...BRANDS_BUILTIN];
let brandBySlug = Object.fromEntries(BRANDS.map((b) => [b.slug, b]));

let DEMO = /[?&#]demo\b/.test(location.search + " " + decodeURIComponent(location.hash));

const S = {
  zip: "",
  brand: null,
  store: null,
  stores: [],
  menu: null,
  cat: "all",
  avail: {},
  mode: "pickup",
  cart: [],
  job: null,
  pollTimer: null,
  modCache: {},
};

const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => "$" + (Number(n) || 0).toFixed(2);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const A = Object.assign({ discount: null, overrides: {}, key: "", adminMode: false }, JSON.parse(localStorage.getItem("fr_admin") || "{}"));
function saveAdmin() {
  localStorage.setItem("fr_admin", JSON.stringify(A));
}

function normalizeBrand(b) {
  if (!b) return null;
  const slug = String(b.slug || "").trim().toLowerCase();
  const name = String(b.name || "").trim() || slug;
  if (!slug || !name) return null;
  const fulfill = (Array.isArray(b.fulfill) ? b.fulfill : String(b.fulfill || "pickup").split(",")).map((s) => s.trim()).filter(Boolean);
  return {
    slug,
    name,
    mark: (b.mark || name.replace(/[^A-Za-z0-9 ]/g, "").trim().slice(0, 2)).toUpperCase(),
    domain: String(b.domain || "").trim(),
    grad: Array.isArray(b.grad) && b.grad.length === 2 ? b.grad : ["#e85d04", "#fb923c"],
    fulfill: fulfill.length ? fulfill : ["pickup"],
    min: b.min ? +b.min : null,
    max: b.max ? +b.max : 200,
    flat4: !!b.flat4,
    card: !!b.card,
    curbside: fulfill.includes("curbside"),
    note: b.note || "",
  };
}

function rebuildBrands() {
  const map = new Map(BRANDS_BUILTIN.map((b) => [b.slug, { ...b }]));
  [...(FR_CFG.brands || []), ...(A.brands || [])].forEach((raw) => {
    const b = normalizeBrand(raw);
    if (b) map.set(b.slug, b);
  });
  BRANDS.length = 0;
  map.forEach((b) => BRANDS.push(b));
  brandBySlug = Object.fromEntries(BRANDS.map((b) => [b.slug, b]));
}

function discountPct() {
  return A.discount != null ? A.discount : FR_CFG.discount != null ? FR_CFG.discount : 50;
}
function overrides() {
  return Object.assign({}, FR_CFG.overrides || {}, A.overrides || {});
}
function sharedKey() {
  return (A.key || "") || (FR_CFG.key || "");
}
const adminOn = () => !!A.adminMode;

function retailOf(it) {
  const o = overrides()[S.brand.slug + ":" + it.product_id];
  if (o != null) return round2(o);
  return round2((Number(it.cost) || 0) * (1 - discountPct() / 100));
}
function menuPriceOf(it) {
  const o = overrides()[S.brand.slug + ":" + it.product_id];
  return o != null ? round2(o) : Number(it.cost) || 0;
}

const store = {
  get key() {
    return localStorage.getItem("fr_key") || sharedKey();
  },
  set key(v) {
    localStorage.setItem("fr_key", v || "");
  },
  get base() {
    return DIRECT_MODE ? API_PREFIX : localStorage.getItem("fr_base") || API_PREFIX;
  },
};

let toastT;
function toast(msg, err) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = err ? "err" : "";
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.add("hidden"), err ? 5000 : 2600);
}

function api(path, opts = {}) {
  const h = { Accept: "application/json" };
  if (DIRECT_MODE && store.key) h.Authorization = "Bearer " + store.key;
  if (opts.body) h["Content-Type"] = "application/json";
  const url = (store.base.replace(/\/$/, "") + "/" + path.replace(/^\//, "")).replace(/([^:]\/)\/+/g, "$1");
  return fetch(url, {
    method: opts.method || "GET",
    headers: h,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  }).then(async (r) => {
    let d = null;
    try {
      d = await r.json();
    } catch {
      /* non-json */
    }
    if (!r.ok) {
      const e = new Error((d && (d.error || d.message)) || "HTTP " + r.status);
      e.code = d && d.code;
      e.status = r.status;
      throw e;
    }
    return d;
  });
}

function setStep(n) {
  document.querySelectorAll(".steps .st, .steps .sconn").forEach((el) => {
    el.classList.toggle("on", Number(el.dataset.s) < n);
  });
  document.querySelectorAll(".steps .st").forEach((el) => {
    el.classList.toggle("on", Number(el.dataset.s) === n);
  });
  ["s-zip", "s-brands", "s-stores", "s-shop", "s-track"].forEach((id, i) => {
    const sec = $("#" + id);
    sec.classList.toggle("hidden", i !== n - 1);
    if (i === n - 1) {
      sec.classList.remove("fadein");
      void sec.offsetWidth;
      sec.classList.add("fadein");
    }
  });
  $("#mobcart").classList.add("hidden");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function cartSubtotal() {
  return S.cart.reduce((a, l) => a + l.cost * l.qty, 0);
}
function cartRetailTotal() {
  return S.cart.reduce((a, l) => a + (l.retail != null ? l.retail : l.cost) * l.qty, 0);
}
function restaurantDueAtStore() {
  const t = S.feeQuote?.api_total;
  if (t == null || Number.isNaN(Number(t))) return null;
  return round2(Number(t));
}
function needsRestaurantVcc(b) {
  if (!b?.card) return false;
  const due = restaurantDueAtStore();
  if (due == null) return false;
  return due > 0.01;
}
function syncCardFieldUI(b) {
  const wrap = $("#cardvcc-wrap");
  if (!wrap) return;
  wrap.classList.toggle("hidden", !needsRestaurantVcc(b));
  const hint = $("#cardnohint");
  if (!hint) return;
  const due = restaurantDueAtStore();
  let msg = "";
  if (b?.card) {
    if (due == null) msg = "Get a live quote to see if a store card is needed.";
    else if (!needsRestaurantVcc(b)) msg = "No store card needed — the $10 promo covers the 7-Eleven charge.";
  }
  hint.textContent = msg;
  hint.classList.toggle("hidden", !msg);
}
function brandCartInfo() {
  return brandBySlug[S.brand.slug];
}
function creditsEstimate() {
  const b = brandCartInfo(),
    sub = cartSubtotal();
  if (b.flat4) return sub > 0 ? 4 : 0;
  return sub > 0 ? Math.max(2, Math.round(sub * 0.8)) : 0;
}
function deliveryCapable(st) {
  return st && (st.can_deliver || st.supports_dispatch);
}
const gradCss = (b) => `--bgrad:linear-gradient(120deg,${b.grad[0]},${b.grad[1]})`;

function needsClientKey() {
  return DIRECT_MODE && !store.key;
}

function openKey() {
  sheet(
    `<h3 id="sheettitle">API key</h3><p class="sub" style="margin:4px 0 10px">Direct API mode — key stays in this browser only.</p>
    <div class="field"><label>Key (dda_…)</label><input id="keyin" value="${esc(store.key)}" placeholder="dda_..."></div>
    <div class="field"><label>API base URL</label><input id="basein" value="${esc(DIRECT_MODE ? store.base : BASE_DEFAULT)}"></div>
    <button class="btn" id="keysav" style="width:100%;margin-top:8px">Save</button>`,
    () => {
      $("#keysav").onclick = () => {
        store.key = $("#keyin").value.trim();
        localStorage.setItem("fr_base", $("#basein").value.trim() || BASE_DEFAULT);
        closeSheet();
        keynote();
        toast("Saved");
      };
    }
  );
}

function keynote() {
  const n = $("#keynote");
  const has = DIRECT_MODE ? !!store.key : true;
  const shared = !!sharedKey();
  if (!DIRECT_MODE) {
    n.textContent = "Orders go through this site's secure connection — no key needed on your device.";
    n.classList.add("ok");
    $("#keybtn").classList.add("hidden");
    return;
  }
  n.textContent = has
    ? shared
      ? "Ready to order — connected to the store."
      : "API key set on this device."
    : "Add your API key to search live restaurants (or use the demo).";
  n.classList.toggle("ok", has);
  $("#keybtn").classList.toggle("hidden", has && shared);
}

function sheet(html, onReady) {
  const v = $("#veil"),
    sh = $("#sheet");
  sh.innerHTML = `<button class="x" type="button" aria-label="Close">✕</button>` + html;
  v.classList.remove("hidden");
  sh.querySelector(".x").onclick = closeSheet;
  if (onReady) onReady();
}
function closeSheet() {
  $("#veil").classList.add("hidden");
  $("#sheet").innerHTML = "";
}

function bindShell() {
  $("#veil").addEventListener("click", (e) => {
    if (e.target.id === "veil") closeSheet();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("#veil").classList.contains("hidden")) closeSheet();
  });
  $("#keybtn").onclick = openKey;
  $("#cartpill").onclick = () => $("#cartpanel").scrollIntoView({ behavior: "smooth", block: "start" });
  $("#mobcarttap").onclick = () => $("#cartpanel").scrollIntoView({ behavior: "smooth", block: "center" });
  $("#mobreview").onclick = () => $("#reviewbtn").click();
  $("#demobtn").onclick = () => {
    DEMO = true;
    S.zip = "90210";
    S.avail = { fg: DEMO_STORES };
    renderBrands();
    setStep(2);
    toast("Demo mode — sample Five Guys data.");
  };
  document.querySelectorAll(".back").forEach((b) => {
    b.onclick = () => {
      const t = b.dataset.back;
      if (t === "zip") setStep(1);
      if (t === "brands") setStep(2);
      if (t === "stores") {
        setStep(3);
        if (S.stores.length) renderStores();
        else if (S.brand) loadStores(S.brand.slug);
      }
    };
  });
}

function onZipGo() {
  const z = $("#zipin").value.trim();
  if (!/^\d{5}$/.test(z)) {
    toast("Enter a 5-digit US ZIP code", 1);
    return;
  }
  if (needsClientKey()) {
    toast("Add an API key or try the demo", 1);
    openKey();
    return;
  }
  S.zip = z;
  S.avail = {};
  $("#brandzip").textContent = "ZIP " + z;
  $("#brandzip2").textContent = z;
  $("#brandhint").textContent = "Checking restaurants near " + z + "…";
  $("#brandgrid").innerHTML = '<div class="skel" style="height:140px"></div>'.repeat(6);
  setStep(2);
  if (DEMO) {
    S.avail = { fg: DEMO_STORES };
    renderBrands();
    return;
  }
  Promise.all(
    BRANDS.map((b) =>
      api(`/${b.slug}/api/v1/stores?zip=${encodeURIComponent(z)}&limit=8`)
        .then((d) => ({ slug: b.slug, stores: (d && d.stores) || [] }))
        .catch(() => ({ slug: b.slug, stores: [] }))
    )
  ).then((rs) => {
    rs.forEach((r) => {
      if (r.stores.length) S.avail[r.slug] = r.stores;
    });
    renderBrands();
  });
}

/* ——— admin ——— */
let adminUnlocked = sessionStorage.getItem("fr_admin_unlock") === "1";
const adminPass = () => A.pass || FR_CFG.pass || "admin123";

function openAdminLogin() {
  sheet(
    `<h3 id="sheettitle">Admin</h3><p class="sub">Enter the admin password.</p>
    <div class="field"><label>Password</label><input id="apass" type="password" autocomplete="current-password"></div>
    <button class="btn" id="alogin" style="width:100%;margin-top:10px">Unlock</button>`,
    () => {
      const tryIt = () => {
        if (($("#apass").value || "") === adminPass()) {
          adminUnlocked = true;
          sessionStorage.setItem("fr_admin_unlock", "1");
          openAdmin();
        } else toast("Wrong password", 1);
      };
      $("#alogin").onclick = tryIt;
      $("#apass").addEventListener("keydown", (e) => {
        if (e.key === "Enter") tryIt();
      });
      setTimeout(() => $("#apass").focus(), 60);
    }
  );
}

function configSnippet() {
  return (
    `// FoodRun — paste into public/config.json or deploy as static config\n` +
    JSON.stringify(
      {
        discount: A.discount != null ? A.discount : 50,
        overrides: A.overrides || {},
        key: DIRECT_MODE ? A.key || FR_CFG.key || "" : "",
        pass: A.pass || FR_CFG.pass || "admin123",
        brands: A.brands || FR_CFG.brands || [],
        siteName: FR_CFG.siteName || "FoodRun",
        tagline: FR_CFG.tagline || "",
      },
      null,
      2
    )
  );
}

function openAdmin() {
  const ov = overrides(),
    dp = discountPct();
  const ovRows =
    Object.entries(ov)
      .map(
        ([k, v]) =>
          `<div class="ovrrow"><span>${esc(k)}</span><span style="display:flex;gap:8px;align-items:center"><b>${money(v)}</b>
    <button type="button" class="back" data-del="${esc(k)}" style="padding:3px 9px">reset</button></span></div>`
      )
      .join("") || '<p class="empty">No per-item overrides yet.</p>';
  sheet(
    `<h3 id="sheettitle">Admin</h3><p class="sub">Pricing and restaurant list for this storefront.</p>
    <div class="grp"><div class="gname">Customer discount</div>
      <div style="display:flex;gap:14px;align-items:center;margin-top:8px">
        <input type="range" id="dslide" min="0" max="100" step="5" value="${dp}" style="flex:1;accent-color:var(--accent)">
        <span><input id="dnum" type="number" min="0" max="100" step="5" value="${dp}" style="width:72px"> <b>% off</b></span>
      </div>
      <div class="modetoggle" style="margin-top:10px">
        ${[25, 50, 75, 80, 90].map((v) => `<button type="button" data-d="${v}" class="${dp === v ? "on" : ""}">${v}%</button>`).join("")}
      </div></div>
    <div class="grp"><div class="gname">Custom restaurants <small>${BRANDS.length} total</small></div>
      ${(A.brands || [])
        .map(
          (b) =>
            `<div class="ovrrow"><span>${esc(b.name)} <small>(${esc(b.slug)})</small></span>
        <button type="button" class="back" data-brdel="${esc(b.slug)}" style="padding:3px 9px">remove</button></div>`
        )
        .join("")}
      <div class="field2" style="margin-top:8px">
        <div class="field"><label>API slug</label><input id="bnslug" placeholder="wingstop"></div>
        <div class="field"><label>Display name</label><input id="bnname" placeholder="Wingstop"></div></div>
      <div class="field2">
        <div class="field"><label>Logo domain</label><input id="bndomain" placeholder="wingstop.com"></div>
        <div class="field"><label>Max cart ($)</label><input id="bnmax" type="number" value="200"></div></div>
      <div class="field"><label>Fulfillment</label><select id="bnful">
          <option value="pickup">Pickup</option><option value="pickup,delivery">Pickup + Delivery</option><option value="curbside">Curbside</option></select></div>
      <button class="btn" id="bnadd" style="width:100%;margin-top:8px">Add restaurant</button></div>
    ${
      DIRECT_MODE
        ? `<div class="grp"><div class="gname">Shared API key</div><div class="field"><input id="akey" value="${esc(A.key || FR_CFG.key || "")}" placeholder="dda_..."></div></div>`
        : `<p class="sub">Production uses server-side <code>FOODRUN_API_KEY</code> — do not put keys in config.json.</p>`
    }
    <div class="grp"><div class="gname">Price overrides</div>${ovRows}</div>
    <label class="opt"><input type="checkbox" id="amode" ${A.adminMode ? "checked" : ""}>
      <span>Admin mode on menu (credits + price editor)</span></label>
    <div class="field"><label>Admin password</label><input id="apass2" value="${esc(adminPass())}"></div>
    <div style="display:flex;gap:8px;margin-top:14px">
      <button type="button" class="btn ghost" id="acopy" style="flex:1">Copy config JSON</button>
      <button type="button" class="btn" id="aexp" style="flex:1">Download config.json</button>
    </div>`,
    () => {
      const setDisc = (v) => {
        A.discount = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
        saveAdmin();
        refreshPricing();
      };
      let t;
      const live = (v) => {
        clearTimeout(t);
        t = setTimeout(() => setDisc(v), 220);
      };
      $("#dslide").oninput = (e) => live(e.target.value);
      $("#dnum").oninput = (e) => live(e.target.value);
      $("#sheet").querySelectorAll("[data-d]").forEach((b) => {
        b.onclick = () => {
          setDisc(b.dataset.d);
          openAdmin();
        };
      });
      const akey = $("#akey");
      if (akey)
        akey.onchange = () => {
          A.key = akey.value.trim();
          saveAdmin();
          keynote();
        };
      $("#sheet").querySelectorAll("[data-del]").forEach((b) => {
        b.onclick = () => {
          delete A.overrides[b.dataset.del];
          saveAdmin();
          refreshPricing();
          openAdmin();
        };
      });
      $("#bnadd").onclick = () => {
        const b = normalizeBrand({
          slug: $("#bnslug").value,
          name: $("#bnname").value,
          domain: $("#bndomain").value,
          max: +$("#bnmax").value || 200,
          fulfill: $("#bnful").value,
        });
        if (!b) {
          toast("Slug and name required", 1);
          return;
        }
        A.brands = (A.brands || []).filter((x) => x.slug !== b.slug).concat([b]);
        saveAdmin();
        rebuildBrands();
        refreshPricing();
        openAdmin();
        toast(b.name + " added");
      };
      $("#sheet").querySelectorAll("[data-brdel]").forEach((b) => {
        b.onclick = () => {
          A.brands = (A.brands || []).filter((x) => x.slug !== b.dataset.brdel);
          saveAdmin();
          rebuildBrands();
          openAdmin();
        };
      });
      $("#amode").onchange = () => {
        A.adminMode = $("#amode").checked;
        saveAdmin();
      };
      $("#apass2").onchange = () => {
        A.pass = $("#apass2").value.trim() || "admin123";
        saveAdmin();
      };
      $("#acopy").onclick = () =>
        navigator.clipboard.writeText(configSnippet()).then(() => toast("Copied"), () => toast("Copy failed", 1));
      $("#aexp").onclick = () => {
        const blob = new Blob([configSnippet()], { type: "application/json" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "config.json";
        a.click();
        URL.revokeObjectURL(a.href);
      };
    }
  );
}

function refreshPricing() {
  $("#kick").textContent = 100 - discountPct() + "% off your total";
  const bc = $("#brandcount");
  if (bc) bc.textContent = BRANDS.length;
  if (S.menu) renderItems();
  if (S.cart.length) {
    S.cart.forEach((l) => {
      const it = findItem(l.product_id);
      if (it) {
        l.menu = menuPriceOf(it);
        l.retail = retailOf(it);
      }
    });
    renderCart();
  }
}

function renderBrands() {
  $("#brandzip").textContent = "ZIP " + S.zip;
  $("#brandzip2").textContent = S.zip;
  const avail = BRANDS.filter((b) => (S.avail || {})[b.slug]);
  if (!avail.length) {
    $("#brandhint").textContent = "No restaurants near this ZIP — try another code or the demo.";
    $("#brandgrid").innerHTML = "";
    return;
  }
  $("#brandhint").textContent = `${avail.length} available — pick one for locations.`;
  $("#brandgrid").innerHTML = avail
    .map(
      (b) => `
    <button type="button" class="brand" data-slug="${b.slug}" style="${gradCss(b)}">
      <div class="top">
        <div class="mark">${esc(b.mark)}${b.domain ? `<img class="blogo" src="https://www.google.com/s2/favicons?domain=${b.domain}&sz=128" alt="" onerror="this.remove()">` : ""}</div>
        <h3>${esc(b.name)}</h3>
        <span class="go">→</span>
      </div>
      <div class="chips" style="margin-top:12px">
        <span class="chip deal">${b.slug === "7now" ? "$10 off $15+" : 100 - discountPct() + "% off"}</span>
        ${b.fulfill.map((f) => `<span class="chip ${f}">${f}</span>`).join("")}
        <span class="chip limit">${b.min ? money(b.min) + " min · " : ""}${money(b.max)} max</span>
      </div>
    </button>`
    )
    .join("");
  $("#brandgrid").querySelectorAll(".brand").forEach((el) => {
    el.onclick = () => loadStores(el.dataset.slug);
  });
}

function loadStores(slug) {
  S.brand = brandBySlug[slug];
  S.stores = [];
  S.cart = [];
  S.mode = S.brand.fulfill[0];
  $("#storebrand").textContent = S.brand.name;
  $("#storehead").textContent = S.brand.name + " near " + S.zip;
  $("#storelist").innerHTML = Array(3).fill('<div class="skel"></div>').join("");
  setStep(3);
  const cached = (S.avail || {})[slug];
  if (cached) {
    S.stores = cached;
    renderStores();
    return;
  }
  api(`/${slug}/api/v1/stores?zip=${encodeURIComponent(S.zip)}&limit=8`)
    .then((d) => {
      S.stores = DEMO && slug === "fg" ? DEMO_STORES : d.stores || [];
      S.avail[slug] = S.stores;
      renderStores();
    })
    .catch((e) => {
      if (DEMO && slug === "fg") {
        S.stores = DEMO_STORES;
        renderStores();
        return;
      }
      $("#storelist").innerHTML = `<p class="empty">${esc(e.message)}${e.status === 401 ? " — check API key / server config" : ""}</p>`;
    });
}

function renderStores() {
  if (!S.stores.length) {
    $("#storelist").innerHTML = '<p class="empty">No locations found.</p>';
    return;
  }
  $("#storelist").innerHTML = S.stores
    .map((st, i) => {
      const open = st.is_open_now || st.has_open_status;
      const chips = [];
      if (st.pickup_available !== false) chips.push('<span class="chip pickup">Pickup</span>');
      if (deliveryCapable(st)) chips.push('<span class="chip delivery">Delivery</span>');
      if (S.brand.curbside) chips.push('<span class="chip curbside">Curbside</span>');
      if (st.minimum_delivery_order) chips.push(`<span class="chip">$${st.minimum_delivery_order} delivery min</span>`);
      return `<button type="button" class="storecard" data-i="${i}" style="${gradCss(S.brand)}" ${open ? "" : "disabled"}>
      <div class="row1"><h3>${esc(st.name)}</h3><span class="dist">${st.distance != null ? st.distance.toFixed(1) + " mi" : ""}</span></div>
      <p class="addr">${esc([st.addr, st.city, st.state, st.zip].filter(Boolean).join(", "))}</p>
      <div class="open ${open ? "yes" : "no"}">${open ? "Open" : "Closed"}${st.pickup_available_time ? ` <span class="hours">· ${esc(st.pickup_available_time)}</span>` : ""}</div>
      <div class="chips" style="margin-top:8px">${chips.join("")}</div>
    </button>`;
    })
    .join("");
  $("#storelist").querySelectorAll(".storecard:not([disabled])").forEach((el) => {
    el.onclick = () => openShop(S.stores[+el.dataset.i]);
  });
}

function openShop(st) {
  S.store = st;
  S.menu = null;
  S.cat = "all";
  S.mode = S.brand.curbside ? "curbside" : S.brand.fulfill[0];
  if (deliveryCapable(st) && S.brand.fulfill.includes("delivery")) S.mode = "pickup";
  $("#shopstore").textContent = st.name;
  $("#shopmeta").textContent = [st.addr, st.city].filter(Boolean).join(", ");
  $("#catbar").innerHTML = "";
  $("#items").innerHTML = '<div class="skel"></div><div class="skel"></div>';
  setStep(4);
  renderCart();
  api(`/${S.brand.slug}/api/v1/menu?store_id=${encodeURIComponent(st.id)}`)
    .then((d) => {
      S.menu = DEMO && S.brand.slug === "fg" ? DEMO_MENU : d;
      renderCats();
      renderItems();
    })
    .catch((e) => {
      if (DEMO && S.brand.slug === "fg") {
        S.menu = DEMO_MENU;
        renderCats();
        renderItems();
        return;
      }
      $("#items").innerHTML = `<p class="empty">${esc(e.message)}</p>`;
    });
}

function renderCats() {
  const cats = S.menu.categories || [];
  $("#catbar").innerHTML =
    `<button type="button" class="cat on" data-c="all">All</button>` +
    cats.map((c) => `<button type="button" class="cat" data-c="${esc(c.slug)}">${esc(c.name)}</button>`).join("");
  $("#catbar").querySelectorAll(".cat").forEach((b) => {
    b.onclick = () => {
      S.cat = b.dataset.c;
      $("#catbar").querySelectorAll(".cat").forEach((x) => x.classList.toggle("on", x === b));
      renderItems();
    };
  });
}

function renderItems() {
  let items = S.menu.items || [];
  if (S.cat !== "all") items = items.filter((it) => (it.category_slug || "") === S.cat);
  if (!items.length) {
    $("#items").innerHTML = '<p class="empty">No items here.</p>';
    return;
  }
  $("#items").innerHTML = items
    .map((it) => {
      const mp = menuPriceOf(it);
      return `
    <article class="item">
      <div class="img" ${it.image_url ? `style="background-image:url('${esc(it.image_url)}')"` : ""}>
        <div class="ph">${it.image_url ? "" : esc(it.name.trim()[0] || "?")}</div>
      </div>
      <div class="body">
        <h4>${esc(it.name)}</h4>
        <div class="desc">${esc(it.description || "")}</div>
        <div class="foot">
          <span class="price">${money(mp)}</span>
          <span style="display:flex;align-items:center;gap:6px">
          ${adminOn() ? `<button type="button" class="priceedit" data-pid="${esc(it.product_id)}">edit</button>` : ""}
          <button type="button" class="addbtn" data-pid="${esc(it.product_id)}" aria-label="Add">+</button></span>
        </div>
      </div>
    </article>`;
    })
    .join("");
  $("#items").querySelectorAll(".addbtn").forEach((b) => {
    b.onclick = () => addToCart(b);
  });
  $("#items").querySelectorAll(".priceedit").forEach((b) => {
    b.onclick = () => editPrice(b.dataset.pid);
  });
}

function editPrice(pid) {
  const it = findItem(pid);
  sheet(
    `<h3 id="sheettitle">Set price</h3><p class="sub">${esc(it.name)} · menu cost ${money(it.cost)}</p>
    <div class="field"><input id="newprice" inputmode="decimal" value="${retailOf(it).toFixed(2)}"></div>
    <div style="display:flex;gap:8px;margin-top:12px">
      <button type="button" class="btn ghost" id="pclr" style="flex:1">Clear</button>
      <button type="button" class="btn" id="pset" style="flex:1">Save</button>
    </div>`,
    () => {
      const inp = $("#newprice");
      inp.focus();
      const key = S.brand.slug + ":" + pid;
      const apply = () => {
        const n = parseFloat(inp.value);
        if (isNaN(n) || n < 0) {
          toast("Invalid price", 1);
          return;
        }
        A.overrides[key] = round2(n);
        saveAdmin();
        closeSheet();
        refreshPricing();
      };
      $("#pset").onclick = apply;
      $("#pclr").onclick = () => {
        delete A.overrides[key];
        saveAdmin();
        closeSheet();
        refreshPricing();
      };
    }
  );
}

function findItem(pid) {
  return (S.menu.items || []).find((i) => String(i.product_id) === String(pid));
}

function addToCart(btn) {
  const pid = btn.dataset.pid,
    it = findItem(pid);
  if (!it) return;
  btn.disabled = true;
  const key = S.brand.slug + ":" + pid;
  const run = (groups) => {
    btn.disabled = false;
    btn.classList.add("done");
    btn.textContent = "✓";
    setTimeout(() => {
      btn.classList.remove("done");
      btn.textContent = "+";
    }, 600);
    applyModifiers(it, groups || []);
  };
  if (S.modCache[key] != null) {
    run(S.modCache[key]);
    return;
  }
  api(`/${S.brand.slug}/api/v1/modifiers?product_id=${encodeURIComponent(pid)}&store_id=${encodeURIComponent(S.store.id)}`)
    .then((d) => {
      const groups = (d && (d.groups || d.modifier_groups)) || [];
      S.modCache[key] = groups;
      run(groups);
    })
    .catch(() => {
      S.modCache[key] = [];
      run([]);
    });
}

function applyModifiers(it, groups) {
  if (!groups.length) {
    pushLine(it, []);
    toast(it.name + " added");
    return;
  }
  let html = `<h3 id="sheettitle">${esc(it.name)}</h3><p class="sub">${money(menuPriceOf(it))} · choose options</p>`;
  groups.forEach((g, gi) => {
    const opts = g.options || g.choices || [];
    const maxN = Number(g.max_selectable || g.max_choice_qty || 1);
    html += `<div class="grp"><div class="gname">${esc(g.description || g.name || "Options")} ${g.mandatory ? "<small>required</small>" : ""}</div>`;
    opts.forEach((o) => {
      const id = o.choice_id != null ? o.choice_id : o.option_id;
      html += `<label class="opt"><input type="${maxN === 1 ? "radio" : "checkbox"}" name="g${gi}" value="${gi}:${esc(id)}">
        <span>${esc(o.label || o.name || id)}${o.price > 0 ? ` (${money(o.price)})` : ""}</span></label>`;
    });
    html += "</div>";
  });
  html += `<button type="button" class="btn" id="modadd" style="width:100%">Add to cart</button>`;
  sheet(html, () => {
    $("#modadd").onclick = () => {
      const sel = { choice_ids: [], choices: [] },
        labels = [];
      $("#sheet").querySelectorAll(".opt input:checked").forEach((inp) => {
        const [gi, id] = inp.value.split(":");
        const g = groups[+gi];
        const o = (g.options || g.choices || []).find((x) => String(x.choice_id ?? x.option_id) === id);
        labels.push(o ? o.label || o.name : id);
        if (String(id).match(/^\d+$/)) sel.choice_ids.push(Number(id));
        else sel.choices.push({ option_id: String(id), group_id: g.id });
      });
      pushLine(it, sel, labels);
      closeSheet();
      toast(it.name + " added");
    };
  });
}

function pushLine(it, sel, labels) {
  const ex = S.cart.find(
    (l) =>
      l.product_id === String(it.product_id) &&
      JSON.stringify(l.choice_ids || []) === JSON.stringify(sel.choice_ids || []) &&
      JSON.stringify(l.choices || []) === JSON.stringify(sel.choices || [])
  );
  if (ex) ex.qty++;
  else
    S.cart.push({
      product_id: String(it.product_id),
      name: it.name,
      cost: Number(it.cost) || 0,
      menu: menuPriceOf(it),
      retail: retailOf(it),
      qty: 1,
      choice_ids: sel.choice_ids || [],
      choices: sel.choices || [],
      labels: labels || [],
    });
  renderCart();
}

function changeQty(i, d) {
  const l = S.cart[i];
  if (!l) return;
  l.qty += d;
  if (l.qty <= 0) S.cart.splice(i, 1);
  renderCart();
}

const BAG = `<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/></svg>`;

function renderCart() {
  const b = brandCartInfo(),
    st = S.store;
  const canDel = deliveryCapable(st) && b.fulfill.includes("delivery");
  const modes = [];
  if (b.curbside) modes.push(["curbside", "Curbside"]);
  else {
    modes.push(["pickup", "Pickup"]);
    if (canDel) modes.push(["delivery", "Delivery"]);
  }
  $("#modetoggle").innerHTML = modes
    .map(([m, l]) => `<button type="button" data-m="${m}" class="${S.mode === m ? "on" : ""}">${l}</button>`)
    .join("");
  $("#modetoggle").querySelectorAll("button").forEach((x) => {
    x.onclick = () => {
      S.mode = x.dataset.m;
      renderCart();
    };
  });

  const qtyTotal = S.cart.reduce((a, l) => a + l.qty, 0);
  if (!S.cart.length) $("#cartlines").innerHTML = `<div class="empty">${BAG}<br>Cart is empty</div>`;
  else
    $("#cartlines").innerHTML = S.cart
      .map(
        (l, i) => `
    <div class="cartline">
      <div class="nm">${esc(l.name)}${l.labels?.length ? `<span class="sel">${esc(l.labels.join(", "))}</span>` : ""}
        <span class="sel">${money(l.menu != null ? l.menu : l.cost)} each</span></div>
      <div class="qty"><button type="button" data-i="${i}" data-d="-1">−</button><span>${l.qty}</span><button type="button" data-i="${i}" data-d="1">+</button></div>
    </div>`
      )
      .join("");
  $("#cartlines").querySelectorAll(".qty button").forEach((x) => {
    x.onclick = () => changeQty(+x.dataset.i, +x.dataset.d);
  });

  const onShop = !$("#s-shop").classList.contains("hidden");
  $("#cartpill").classList.toggle("show", qtyTotal > 0 && onShop);
  $("#cartcnt").textContent = qtyTotal;
  $("#cartpillamt").textContent = money(cartRetailTotal());
  const n2 = $("#cartn2");
  n2.textContent = qtyTotal;
  n2.classList.toggle("hidden", !qtyTotal);

  const mob = $("#mobcart");
  mob.classList.toggle("hidden", !(onShop && qtyTotal > 0));
  mob.setAttribute("aria-hidden", !(onShop && qtyTotal > 0));
  $("#mobcartcnt").textContent = qtyTotal;
  $("#mobcartamt").textContent = money(cartRetailTotal());

  const sub = cartSubtotal();
  const cap = b.max || 100,
    floor = b.min || 0;
  $("#capfill").style.width = Math.min(100, (sub / cap) * 100) + "%";
  $("#capfill").classList.toggle("over", sub > cap);
  $("#capnow").textContent = money(sub);
  $("#capmax").textContent = (b.min ? `${money(b.min)}–` : "") + "max " + money(cap);

  const rtot = cartRetailTotal();
  const dispSub = S.cart.reduce((a, l) => a + (l.menu != null ? l.menu : l.cost) * l.qty, 0);
  const disc = round2(dispSub - rtot);
  $("#carttotals").innerHTML =
    sub > 0
      ? `<div class="r"><span>Subtotal</span><span>${money(dispSub)}</span></div>
    ${disc > 0 ? `<div class="r"><span>Discount</span><span class="good">−${money(disc)}</span></div>` : ""}
    <div class="r"><span>Total</span><span style="font-weight:800">${money(rtot)}</span></div>
    ${adminOn() ? `<div class="r"><span>Your cost</span><span>${creditsEstimate()} credits</span></div>` : ""}`
      : "";

  const ok = sub > 0 && (b.min ? sub >= b.min : true) && sub <= cap;
  let rbLabel = "Review order";
  if (!ok && sub > 0 && sub < floor) rbLabel = `Add ${money(floor - sub)} for minimum`;
  else if (!ok && sub > cap) rbLabel = `Over ${money(cap)} max`;
  const rb = $("#reviewbtn");
  rb.disabled = !ok;
  rb.textContent = rbLabel;
  const mrb = $("#mobreview");
  mrb.disabled = !ok;
  mrb.textContent = ok ? "Checkout" : rbLabel;
}

$("#reviewbtn").onclick = () => {
  const b = brandCartInfo();
  const items = S.cart.map((l) => {
    const it = { product_id: l.product_id, name: l.name, quantity: l.qty };
    if (l.choice_ids?.length) it.choice_ids = l.choice_ids;
    if (l.choices?.length) it.choices = l.choices;
    return it;
  });
  const body = { brand: b.slug, store_id: String(S.store.id), items };
  openReview(body);
};

function openReview(body) {
  const b = brandCartInfo(),
    st = S.store;
  let extra = "";
  if (S.mode === "delivery") {
    extra = `<div class="field2">
      <div class="field"><label>Street</label><input id="dstreet"></div>
      <div class="field"><label>Apt (opt)</label><input id="dbuild"></div></div>
      <div class="field2">
        <div class="field"><label>City</label><input id="dcity" value="${esc(st.city || "")}"></div>
        <div class="field"><label>State</label><input id="dstate" maxlength="2" value="${esc((st.state || "").toUpperCase())}"></div></div>
      <div class="field2">
        <div class="field"><label>ZIP</label><input id="dzip" maxlength="5" value="${esc(S.zip)}"></div>
        <div class="field"><label>Phone</label><input id="dphone" inputmode="tel"></div></div>
      <div class="field"><label>Tip ($)</label><input id="dtip" type="number" min="0" value="0"></div>`;
    body.delivery_address = {};
    body.phone = "";
  }
  if (b.curbside) {
    extra += `<div class="field2">
      <div class="field"><label>Vehicle make</label><input id="cvmake"></div>
      <div class="field"><label>Model</label><input id="cvmodel"></div></div>
      <div class="field"><label>Color</label><input id="cvcolor"></div>`;
  }
  if (b.card) {
    extra += `<p id="cardnohint" class="payhint hidden"></p>
    <div id="cardvcc-wrap" class="field hidden"><label>Card to pay remaining balance at 7-Eleven</label><input id="cardvcc" placeholder="number,exp,cvv,zip"></div>`;
  }
  sheet(
    `<h3 id="sheettitle">Review order</h3>
    <p class="sub">${esc(S.brand.name)} · ${esc(st.name)} · ${esc(S.mode)}</p>
    ${S.cart.map((l) => `<div class="estrow"><span>${l.qty}× ${esc(l.name)}</span><span>${money((l.menu != null ? l.menu : l.cost) * l.qty)}</span></div>`).join("")}
    <div class="field"><label>Name</label><input id="pname" placeholder="First Last"></div>
    <div class="field"><label>Pickup time (optional)</label><input id="ptime" placeholder="ASAP"></div>
    ${extra}
    <div id="estbox"></div>
    <button type="button" class="btn ghost" id="estbtn" style="width:100%;margin:12px 0">Get live quote</button>
    <button type="button" class="btn" id="placebtn" style="width:100%" disabled>Place order</button>`,
    () => {
      const collect = () => {
        const payload = { ...body, items: body.items };
        const nm = $("#pname").value.trim();
        if (nm) payload.pickup_name = nm;
        const pt = $("#ptime").value.trim();
        if (pt) payload.pickup_time = pt;
        if (S.mode === "delivery") {
          const zipv = $("#dzip").value.trim();
          payload.delivery_address = {
            street: $("#dstreet").value.trim(),
            city: $("#dcity").value.trim(),
            state: $("#dstate").value.trim().toUpperCase(),
            zip: zipv,
            dropoff_option: "leave_at_door",
          };
          const inst = $("#dbuild").value.trim();
          if (inst) payload.delivery_address.instructions = inst;
          payload.phone = $("#dphone").value.replace(/\D/g, "");
          payload.delivery_tip = Number($("#dtip").value) || 0;
        }
        if (b.curbside) {
          payload.curbside = { make: $("#cvmake").value.trim(), model: $("#cvmodel").value.trim(), color: $("#cvcolor").value.trim() };
        }
        if (b.card && $("#cardvcc")?.value.trim()) payload.vcc = $("#cardvcc").value.trim();
        return payload;
      };
      $("#estbtn").onclick = () => {
        const p = collect();
        if (S.mode === "delivery") {
          const a = p.delivery_address;
          if (!a.street || !a.city || !a.zip) {
            toast("Street, city, ZIP required", 1);
            return;
          }
          if (!/^\d{10}$/.test(p.phone || "")) {
            toast("10-digit phone required", 1);
            return;
          }
        }
        $("#estbox").innerHTML = '<p class="empty">Quoting…</p>';
        $("#estbtn").disabled = true;
        api("/food/api/v1/preview", { method: "POST", body: p })
          .then((q) => {
            let h = "";
            if (q.ready_time) h += `<div class="estrow"><span>Ready</span><span>${esc(q.ready_time)}</span></div>`;
            h += `<div class="estrow"><span>Subtotal</span><span>${money(q.subtotal)}</span></div>`;
            const disc = round2(q.subtotal - cartRetailTotal());
            if (disc > 0) h += `<div class="estrow"><span>Discount</span><span class="good">−${money(disc)}</span></div>`;
            if (q.tax != null) h += `<div class="estrow"><span>Tax</span><span>${money(q.tax)}</span></div>`;
            if (q.delivery_fee != null) h += `<div class="estrow"><span>Delivery</span><span>${money(q.delivery_fee)}</span></div>`;
            h += `<div class="estrow total"><span>Your total</span><span>${money(cartRetailTotal())}</span></div>`;
            S.feeQuote = { api_total: q.total != null ? Number(q.total) : null };
            syncCardFieldUI(b);
            $("#estbox").innerHTML = h;
            $("#placebtn").disabled = false;
            $("#estbtn").disabled = false;
          })
          .catch((e) => {
            $("#estbox").innerHTML = `<p class="empty">${esc(e.message)}</p>`;
            $("#estbtn").disabled = false;
          });
      };
      $("#placebtn").onclick = () => {
        const p = collect();
        if (b.card) {
          const due = restaurantDueAtStore();
          if (due == null) {
            toast("Get a live quote first", 1);
            return;
          }
          if (needsRestaurantVcc(b) && !$("#cardvcc")?.value.trim() && !p.vcc) {
            toast("Card required for the remaining store balance", 1);
            return;
          }
        }
        $("#placebtn").disabled = true;
        $("#placebtn").textContent = "Placing…";
        api("/food/api/v1/orders", { method: "POST", body: p })
          .then((d) => {
            closeSheet();
            startTrack(d.job_id);
          })
          .catch((e) => {
            $("#placebtn").disabled = false;
            $("#placebtn").textContent = "Place order";
            toast(e.message + (e.code ? " (" + e.code + ")" : ""), 1);
          });
      };
    }
  );
}

function startTrack(jobId) {
  S.job = jobId;
  setStep(5);
  $("#trackbox").innerHTML = `<h2>Placing order…</h2><p class="sub">Usually a few seconds.</p><div class="spin"></div>`;
  poll();
}

function poll() {
  clearTimeout(S.pollTimer);
  api("/food/api/v1/orders/" + encodeURIComponent(S.job))
    .then((d) => {
      if (d.status === "confirmed") {
        renderReceipt(d);
        return;
      }
      if (d.status === "failed") {
        renderFailed(d);
        return;
      }
      S.pollTimer = setTimeout(poll, 4000);
    })
    .catch((e) => {
      $("#trackbox").innerHTML = `<div class="big-bad">Error</div><p class="sub">${esc(e.message)}</p>
        <div class="btnrow"><button type="button" class="btn ghost" onclick="location.reload()">Start over</button></div>`;
    });
}

function renderReceipt(d) {
  const r = d.receipt || {};
  const rows = [
    ["Restaurant", r.vendor_name],
    ["Address", r.store_address],
    ["Mode", r.occasion],
    ["Ready", r.ready_time],
    ["Items", (r.items || []).join(", ")],
    ["Total", r.total],
    ["Order #", r.order_id || r.order_ref],
  ].filter(([, v]) => v);
  $("#trackbox").innerHTML = `
    <div class="big-ok">Order confirmed</div>
    <p class="sub">Credits used: ${d.credit_used ?? "—"}</p>
    <div class="receipt">${rows.map(([k, v]) => `<div class="r"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`).join("")}</div>
    <div class="btnrow">
      ${r.receipt_url ? `<a class="btn ghost" href="${esc(r.receipt_url)}" target="_blank" rel="noopener">Confirmation</a>` : ""}
      <button type="button" class="btn ghost" onclick="location.reload()">New order</button>
    </div>`;
}

function renderFailed(d) {
  $("#trackbox").innerHTML = `<div class="big-bad">Order failed</div><p class="sub">${esc(d.error || "Could not place order.")}</p>
    <div class="btnrow"><button type="button" class="btn" onclick="location.reload()">Try again</button></div>`;
}

export async function init() {
  try {
    const res = await fetch("/config.json", { cache: "no-store" });
    if (res.ok) FR_CFG = await res.json();
  } catch {
    /* optional */
  }
  rebuildBrands();
  bindShell();
  $("#adminbtn").onclick = () => (adminUnlocked ? openAdmin() : openAdminLogin());
  $("#zipgo").onclick = onZipGo;
  $("#zipin").addEventListener("keydown", (e) => {
    if (e.key === "Enter") onZipGo();
  });
  const savedZip = localStorage.getItem("fr_zip");
  if (savedZip) $("#zipin").value = savedZip;
  $("#zipin").addEventListener("change", () => {
    const z = $("#zipin").value.trim();
    if (/^\d{5}$/.test(z)) localStorage.setItem("fr_zip", z);
  });
  if (FR_CFG.siteName) document.title = FR_CFG.siteName + " — Pickup & Delivery";
  if (FR_CFG.tagline) $("#herotag").textContent = FR_CFG.tagline;
  refreshPricing();
  keynote();
  setStep(1);
}