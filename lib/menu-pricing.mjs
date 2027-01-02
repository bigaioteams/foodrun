export function roundPrice(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0;
  return Math.round(x * 100) / 100;
}

/** Best-effort menu line price from Woolix menu item (Red Robin often uses `price` or base `cost` 0). */
export function menuItemBaseCost(item) {
  if (!item || typeof item !== "object") return 0;
  for (const key of ["cost", "price", "base_price", "retail_price", "unit_price", "amount"]) {
    const n = Number(item[key]);
    if (Number.isFinite(n) && n > 0) return roundPrice(n);
  }
  return 0;
}

export function modifierOptionPrice(opt) {
  if (!opt || typeof opt !== "object") return 0;
  for (const key of ["price", "cost", "extra_price", "amount"]) {
    const n = Number(opt[key]);
    if (Number.isFinite(n) && n > 0) return roundPrice(n);
  }
  return 0;
}

export function normalizeMenuPayload(menu) {
  if (!menu || typeof menu !== "object") return menu;
  if (!Array.isArray(menu.items)) return menu;
  return {
    ...menu,
    items: menu.items.map((it) => {
      const base = menuItemBaseCost(it);
      return base > 0 ? { ...it, cost: base } : { ...it };
    }),
  };
}

function modifierOptionDedupeKey(opt) {
  if (!opt || typeof opt !== "object") return null;
  if (opt.choice_id != null && opt.choice_id !== "") {
    const n = Number(opt.choice_id);
    if (Number.isFinite(n)) return `c:${n}`;
  }
  if (opt.option_id != null && String(opt.option_id).trim() !== "") {
    return `o:${String(opt.option_id).trim()}`;
  }
  return null;
}

function addModifierPriceOnce(seen, opt, bump) {
  const key = modifierOptionDedupeKey(opt);
  if (!key || seen.has(key)) return;
  seen.add(key);
  bump(opt);
}

export function modifierAddForSelection(groups, sel) {
  if (!Array.isArray(groups) || !groups.length || !sel) return 0;
  let add = 0;
  const seen = new Set();
  const flat = [];
  const walk = (list) => {
    if (!Array.isArray(list)) return;
    for (const g of list) {
      flat.push(g);
      for (const o of g.options || g.choices || []) {
        const sub = o.sub_groups || o.subgroups;
        if (Array.isArray(sub)) walk(sub);
      }
    }
  };
  walk(groups);
  const bump = (o) => {
    const p = modifierOptionPrice(o);
    if (p > 0) add += p;
  };
  for (const id of sel.choice_ids || []) {
    for (const g of flat) {
      const o = (g.options || g.choices || []).find((x) => Number(x.choice_id ?? x.option_id) === Number(id));
      if (o) {
        addModifierPriceOnce(seen, o, bump);
        break;
      }
    }
  }
  for (const c of sel.choices || []) {
    const oid = c.option_id ?? c.choice_id;
    if (oid == null) continue;
    for (const g of flat) {
      const o = (g.options || g.choices || []).find((x) => String(x.option_id ?? x.choice_id) === String(oid));
      if (o) {
        addModifierPriceOnce(seen, o, bump);
        break;
      }
    }
  }
  return roundPrice(add);
}