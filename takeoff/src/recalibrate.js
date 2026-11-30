// Recalibration: what happens to a sheet's stored quantities when its scale
// changes.
//
// Geometry does NOT move. `verts_norm` is normalized to the sheet frame and
// is the source of truth; changing the scale changes only what those
// vertices are worth. Counts are untouched -- a count is not a dimension.
//
// Every dimensional quantity is RE-PRICED FROM GEOMETRY. There used to be a
// fast path that multiplied the cached numbers by new/old scale. It was
// wrong for most of what a sheet carries: a plan area goes with the SQUARE
// of the scale, a linear run's vertical legs and a wall's height are stated
// feet that do not scale at all, `plan_lf` / `vertical_lf` were left stale,
// and rescaling already-rounded numbers drifts on every round trip. Pricing
// is linear in the vertex count, so there was no real time to save.

import { priceShape } from "./pricing.js";

/**
 * Reprice one sheet's shapes for a new scale, as a unit.
 *
 * @param shapes        every shape on the sheet
 * @param dims          the sheet's logical image size
 * @param feetPerPx     the NEW scale
 * @param conditions    all conditions (for the defaults a shape inherits)
 * @param _prevFeetPerPx the scale being replaced. Accepted for compatibility;
 *                      not used, because quantities are priced from geometry.
 */
// eslint-disable-next-line no-unused-vars
export function repriceSheet(shapes, dims, feetPerPx, conditions, _prevFeetPerPx = null) {
  const byId = new Map(shapes.map((s) => [s.id, s]));
  const conds = new Map((conditions || []).map((c) => [c.id, c]));

  return shapes.map((shape) => {
    if (shape.measure_role === "count") return shape;

    const computed = priceShape(shape, dims, feetPerPx, conds.get(shape.condition_id));
    const next = { ...shape, computed };

    // A deduct that was reconciled into a parent carries the parent's frozen
    // pre-cut snapshot, so deleting the deduct can put the parent back. That
    // snapshot holds quantities too, priced at the OLD scale: re-price it
    // from its own geometry, or deleting the cut-out after a recalibration
    // restores the parent at the wrong scale.
    const prevSnap = shape.origin?.parent_prev;
    if (prevSnap && Array.isArray(prevSnap.verts_norm)) {
      const parent = byId.get(shape.cuts_shape_id);
      const uncut = {
        ...(parent || {}),
        measure_role: parent?.measure_role || "floor_area",
        verts_norm: prevSnap.verts_norm,
        verts_norm_voids: prevSnap.verts_norm_voids,
      };
      next.origin = {
        ...shape.origin,
        parent_prev: {
          ...prevSnap,
          computed: priceShape(uncut, dims, feetPerPx,
            conds.get(parent?.condition_id ?? shape.condition_id)),
        },
      };
    }
    return next;
  });
}

/**
 * The shapes on a sheet that a recalibration would change. Used to warn
 * before a destructive recalibrate and to decide whether the change is worth
 * a journal entry at all.
 */
export function shapesAffectedByRecalibration(shapes, sheetId) {
  return (shapes || []).filter(
    (s) => s.sheet_id === sheetId && s.measure_role !== "count",
  );
}
