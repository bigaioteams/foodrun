/**
 * Build Woolix order item modifier payloads (choice_ids / choices) consistently.
 * @see Woolix OpenAPI Food Pickup — items[].choice_ids and items[].choices
 */

export function modifierGroupId(g) {
  if (!g || typeof g !== "object") return "";
  const id = g.id ?? g.group_id ?? g.modifier_group_id;
  return id != null && id !== "" ? String(id) : "";
}

export function optionChoiceId(o) {
  if (!o || typeof o !== "object") return null;
  if (o.choice_id == null || o.choice_id === "") return null;
  const n = Number(o.choice_id);
  return Number.isFinite(n) && Number.isSafeInteger(n) ? n : null;
}

export function optionStringId(o) {
  if (!o || typeof o !== "object") return "";
  if (o.option_id != null && String(o.option_id).trim() !== "") return String(o.option_id).trim();
  return "";
}

/** Record one selected modifier option into sel { choice_ids, choices }. */
export function pushModifierSelection(sel, group, option, { parentOptionId = "" } = {}) {
  if (!sel || !group || !option) return;
  if (!Array.isArray(sel.choice_ids)) sel.choice_ids = [];
  if (!Array.isArray(sel.choices)) sel.choices = [];
  const gid = modifierGroupId(group);
  const optId = optionStringId(option);
  const cid = optionChoiceId(option);

  if (optId) {
    const row = { option_id: optId };
    if (gid) row.group_id = gid;
    if (parentOptionId) row.parent_option_id = parentOptionId;
    sel.choices.push(row);
    return;
  }
  if (cid != null) {
    sel.choice_ids.push(cid);
    const row = { choice_id: cid };
    if (gid) row.group_id = gid;
    if (parentOptionId) row.parent_option_id = parentOptionId;
    sel.choices.push(row);
  }
}

export function dedupeChoices(choices) {
  if (!Array.isArray(choices)) return [];
  const seen = new Set();
  const out = [];
  for (const c of choices) {
    if (!c || typeof c !== "object") continue;
    const key = JSON.stringify(c);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

/** Cart line → Woolix items[] entry. */
export function woolixItemFromCartLine(line) {
  const it = {
    product_id: String(line.product_id),
    quantity: Math.max(1, Number(line.qty) || 1),
  };
  if (line.name) it.name = String(line.name);
  const choice_ids = Array.isArray(line.choice_ids) ? [...line.choice_ids] : [];
  const choices = dedupeChoices(line.choices);
  if (choice_ids.length) it.choice_ids = choice_ids;
  if (choices.length) it.choices = choices;
  return it;
}

export function normalizeWoolixOrderItems(items) {
  if (!Array.isArray(items)) return [];
  return items.map((line) => {
    if (!line || typeof line !== "object") return line;
    return woolixItemFromCartLine(line);
  });
}

export function normalizeWoolixOrderPayload(payload) {
  if (!payload || typeof payload !== "object") return payload;
  const next = { ...payload };
  if (Array.isArray(next.items)) next.items = normalizeWoolixOrderItems(next.items);
  return next;
}

export function modifierFetchMode(orderMode) {
  const m = String(orderMode || "").toLowerCase();
  return m === "delivery" ? "delivery" : "carryout";
}

export function walkModifierGroups(groups, fn, parentOptionId = "") {
  if (!Array.isArray(groups)) return;
  for (const g of groups) {
    fn(g, parentOptionId);
    const opts = g.options || g.choices || [];
    for (const o of opts) {
      const sub = o.sub_groups || o.subgroups;
      if (Array.isArray(sub) && sub.length) walkModifierGroups(sub, fn, optionStringId(o) || "");
    }
  }
}

export function validateMandatoryModifiers(groups, sel) {
  if (!Array.isArray(groups) || !groups.length) return null;
  const errors = [];
  walkModifierGroups(groups, (g) => {
    if (!g.mandatory) return;
    const min = Math.max(1, Number(g.min_selectable ?? g.min_choice_qty ?? 1) || 1);
    const opts = g.options || g.choices || [];
    const gid = modifierGroupId(g);
    let n = 0;
    for (const o of opts) {
      const optId = optionStringId(o);
      const cid = optionChoiceId(o);
      if (optId && (sel.choices || []).some((c) => String(c.option_id) === optId && (!gid || String(c.group_id || "") === gid)))
        n++;
      else if (cid != null && ((sel.choice_ids || []).includes(cid) || (sel.choices || []).some((c) => Number(c.choice_id) === cid)))
        n++;
    }
    if (n < min) errors.push(g.description || g.name || "Required customization");
  });
  return errors.length ? errors[0] : null;
}