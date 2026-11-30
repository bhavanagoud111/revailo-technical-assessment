// The editing operations an estimator performs on measurements after they
// exist: copy, duplicate, paste, change a wall's height, change a
// condition's default, convert a measurement from one role to another, and
// undo a cut-out.
//
// Every operation here returns NEW records; nothing mutates in place. The
// caller owns the shape list.

import { priceShape, ownWallHeightFt } from "./pricing.js";
import { mintId } from "./model.js";

/**
 * The height fields a wall carries onto a copy: its own height when it states
 * one (0 included -- a stated zero is a stated height), or an explicit
 * "follows its condition". Nothing for any other role.
 */
function wallHeightFields(shape) {
  if (shape?.measure_role !== "surface_area") return {};
  const own = ownWallHeightFt(shape);
  return own != null
    ? { height_ft: own, height_source: "override" }
    : { height_source: "condition" };
}

/**
 * A height typed or passed in, as feet: a finite number >= 0 (0 included),
 * or a numeric string. Anything else -- missing, empty, a boolean, an array
 * -- is NOT a height, and must not slip through `Number()` as 0 or 1.
 */
function heightInput(v, what) {
  const ok = (typeof v === "number") || (typeof v === "string" && v.trim() !== "");
  const h = ok ? Number(v) : NaN;
  if (!Number.isFinite(h) || h < 0) {
    throw new Error(`${what} must be a finite, non-negative number of feet.`);
  }
  return h;
}

/**
 * Lift a shape onto the clipboard. The clipboard entry is deliberately not a
 * whole shape: ids, provenance and cut-out links do not travel with a copy.
 * A wall's own height DOES travel: it is a stated value, not something
 * measured off the drawing, so no paste re-measures it.
 */
export function copyShape(shape) {
  if (!shape) return null;
  return {
    condition_id: shape.condition_id,
    measure_role: shape.measure_role,
    verts_norm: shape.verts_norm.map((v) => [...v]),
    verts_norm_voids: (shape.verts_norm_voids || []).map((r) => r.map((v) => [...v])),
    label: shape.label,
    from_sheet: shape.sheet_id,
    ...wallHeightFields(shape),
    ...(shape.rise_ft != null ? { rise_ft: shape.rise_ft } : {}),
    ...(shape.drop_ft != null ? { drop_ft: shape.drop_ft } : {}),
  };
}

/**
 * How far to nudge a same-sheet paste along one axis. The WHOLE shape moves
 * by one amount so it stays the shape it was: clamping vertices one at a time
 * squashed anything near the sheet edge, and the copy quietly measured less
 * than its original. Nudge forward when that stays on the sheet, else back,
 * else (a shape spanning the sheet) not at all on this axis.
 */
function nudgeFor(coords, offset) {
  const lo = Math.min(...coords);
  const hi = Math.max(...coords);
  if (hi + offset <= 1) return offset;
  if (lo - offset >= 0) return -offset;
  return 0;
}

/**
 * Drop clipboard entries onto a sheet.
 *
 * Pasting onto the SAME sheet nudges the copy so it is visible; pasting onto
 * another sheet keeps the same relative position. Either way the copy is
 * re-priced against the TARGET sheet's scale: lengths and areas are measured
 * off the drawing, a wall's own height is not.
 */
export function pasteShapes(clipboard, target, conditions, offset = 0.03) {
  const conds = new Map((conditions || []).map((c) => [c.id, c]));
  return (clipboard || []).map((entry) => {
    const sameSheet = entry.from_sheet === target.sheet_id;
    const all = [...entry.verts_norm, ...(entry.verts_norm_voids || []).flat()];
    const dx = sameSheet && all.length ? nudgeFor(all.map((v) => v[0]), offset) : 0;
    const dy = sameSheet && all.length ? nudgeFor(all.map((v) => v[1]), offset) : 0;
    const move = ([x, y]) => [x + dx, y + dy];
    const verts = entry.verts_norm.map(move);
    const voids = (entry.verts_norm_voids || []).map((ring) => ring.map(move));
    const shape = {
      id: mintId("shp"),
      sheet_id: target.sheet_id,
      condition_id: entry.condition_id,
      measure_role: entry.measure_role,
      verts_norm: verts,
      ...(voids.length ? { verts_norm_voids: voids } : {}),
      ...(entry.label ? { label: entry.label } : {}),
      ...wallHeightFields(entry),
      ...(entry.rise_ft != null ? { rise_ft: entry.rise_ft } : {}),
      ...(entry.drop_ft != null ? { drop_ft: entry.drop_ft } : {}),
      origin: { method: "manual", copied: true },
    };
    return {
      ...shape,
      computed: priceShape(shape, target.dims, target.feet_per_px, conds.get(shape.condition_id)),
    };
  });
}

/** Copy a shape and immediately paste it back onto its own sheet. */
export function duplicateShape(shape, sheet, conditions, offset = 0.03) {
  const entry = copyShape(shape);
  if (!entry) return [];
  return pasteShapes([entry], sheet, conditions, offset);
}

/**
 * Give one wall its own height.
 *
 * @param heightFt the height in internal FEET
 */
export function setWallHeight(shape, heightFt, sheet, cond) {
  if (shape.measure_role !== "surface_area") {
    throw new Error("Only a wall measurement carries a height.");
  }
  const h = heightInput(heightFt, "A wall height");
  const next = { ...shape, height_ft: h, height_source: "override" };
  return { ...next, computed: priceShape(next, sheet.dims, sheet.feet_per_px, cond) };
}

/**
 * Put a wall back on its condition's height. This is NOT "set it to 0": the
 * wall's own `height_ft` is removed outright so no reader can mistake the
 * cleared state for a stated zero.
 */
export function clearWallHeight(shape, sheet, cond) {
  if (shape.measure_role !== "surface_area") return shape;
  const { height_ft: _dropped, ...rest } = shape;
  const next = { ...rest, height_source: "condition" };
  return { ...next, computed: priceShape(next, sheet.dims, sheet.feet_per_px, cond) };
}

/**
 * Change a condition's default wall height and re-flow the walls that follow
 * it. Sheets are keyed by id so each wall reprices against its own scale.
 * A wall that states its own height is left exactly as it is -- not even
 * re-priced, so not one of its numbers can move.
 */
export function changeConditionHeight(conditions, shapes, conditionId, heightFt, sheets) {
  const h = heightInput(heightFt, "A condition height");
  const nextConditions = conditions.map((c) =>
    c.id === conditionId ? { ...c, height_ft: h } : c,
  );
  const condById = new Map(nextConditions.map((c) => [c.id, c]));
  const sheetById = new Map((sheets || []).map((s) => [s.sheet_id, s]));

  const nextShapes = shapes.map((s) => {
    if (s.condition_id !== conditionId) return s;
    if (s.measure_role !== "surface_area") return s;
    if (ownWallHeightFt(s) != null) return s;
    const sheet = sheetById.get(s.sheet_id);
    if (!sheet || !sheet.feet_per_px) return s;
    return {
      ...s,
      computed: priceShape(s, sheet.dims, sheet.feet_per_px, condById.get(s.condition_id)),
    };
  });

  return { conditions: nextConditions, shapes: nextShapes };
}

/**
 * Move a measurement to a different condition. The measurement keeps its
 * geometry and its own stated values (a wall's own height included); what it
 * inherits changes.
 */
export function reassignCondition(shape, conditionId, sheet, conditions) {
  const conds = new Map((conditions || []).map((c) => [c.id, c]));
  const next = { ...shape, condition_id: conditionId };
  return {
    ...next,
    computed: priceShape(next, sheet.dims, sheet.feet_per_px, conds.get(conditionId)),
  };
}

/**
 * Delete a deduct that was reconciled into a parent, and put the parent back
 * the way it was before the cut. The parent's pre-cut state was frozen onto
 * the deduct at cut time precisely so this can work after the undo journal
 * is gone.
 *
 * @returns {{ shapes: any[], restored: string | null }}
 */
export function deleteCutout(shapes, deductId) {
  const deduct = shapes.find((s) => s.id === deductId);
  if (!deduct) return { shapes, restored: null };
  const snap = deduct.origin?.parent_prev;
  const parentId = deduct.cuts_shape_id;
  const out = shapes.filter((s) => s.id !== deductId);
  if (!snap || !parentId) return { shapes: out, restored: null };
  return {
    shapes: out.map((s) =>
      s.id === parentId
        ? {
            ...s,
            verts_norm: snap.verts_norm,
            verts_norm_voids: snap.verts_norm_voids,
            computed: snap.computed,
          }
        : s,
    ),
    restored: parentId,
  };
}
