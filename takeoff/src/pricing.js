// The ONE role-aware measurement pricer. Anything that needs the numbers a
// shape contributes -- the canvas readout, the report roll-up, the load-time
// heal, the agent API -- comes through here, so no two surfaces can disagree
// about what a shape measures.
//
// `dims` is the sheet's logical image size (the frame `verts_norm` normalizes
// against). `feetPerPx` is that sheet's scale at the SAME baseline. `cond` is
// the shape's condition record, which carries the defaults a shape may not
// state for itself.

import { ringMetrics, runLength, ringWithVoidsMetrics, toPixels } from "./geometry.js";
import { numOrNull } from "./num.js";

/**
 * The vertical legs a linear run carries: rise and drop, in feet.
 *
 * The condition's `rise_ft` / `drop_ft` are the DEFAULTS for its runs and
 * re-flow them live. A run that carries its own value overrides that field
 * outright, even to 0 -- a run with no drop is a stated fact, not a missing
 * one. Each field resolves on its own, so a run can keep the condition's rise
 * and override only its drop. Negative or non-numeric values read as 0.
 */
export function linearVerticalFt(shape, cond) {
  // a DERIVED run (a base minted from a room's perimeter, a transition where
  // two finishes meet) is a floor-level line by construction -- it never
  // takes a leg, whatever its condition's defaults say
  if (shape?.origin?.derived) return { rise: 0, drop: 0 };
  const pick = (own, dflt) => {
    const v = own != null && own !== "" ? Number(own) : Number(dflt);
    return Number.isFinite(v) && v > 0 ? v : 0;
  };
  return {
    rise: pick(shape?.rise_ft, cond?.rise_ft),
    drop: pick(shape?.drop_ft, cond?.drop_ft),
  };
}

/** A height a record may carry: a finite number >= 0, or `null` for absent. */
function heightOrNull(v) {
  const n = numOrNull(v);
  return n != null && n >= 0 ? n : null;
}

/**
 * Does this wall state a height of its own? The ONE rule, shared by pricing,
 * every report, copy/paste and the loader.
 *
 *   height_source "override"   -> yes, `height_ft` -- INCLUDING 0. A stated
 *                                 zero means zero wall area; it never falls
 *                                 back to the condition.
 *   height_source "condition"  -> no. Any `height_ft` left on the record is
 *                                 not meaningful and is ignored.
 *   height_source absent       -> a record from a build that predates the
 *                                 field. Those builds priced a wall at
 *                                 `height_ft || condition`, so a positive
 *                                 `height_ft` WAS an override (and is what the
 *                                 cached area was priced at), while 0 or
 *                                 nothing meant the condition. Reading it the
 *                                 same way keeps its numbers where they were.
 *
 * @returns {number | null} the wall's own height in feet, or null when it
 *   follows its condition.
 */
export function ownWallHeightFt(shape) {
  if (!shape || shape.measure_role !== "surface_area") return null;
  const own = heightOrNull(shape.height_ft);
  if (shape.height_source === "override") return own;
  if (shape.height_source === "condition") return null;
  return own != null && own > 0 ? own : null;
}

/**
 * The height a wall is quantified at, and where it came from.
 *
 * @returns {{ height_ft: number, height_source: "condition" | "override" }}
 */
export function resolveWallHeight(shape, cond) {
  const own = ownWallHeightFt(shape);
  if (own != null) return { height_ft: own, height_source: "override" };
  return { height_ft: heightOrNull(cond?.height_ft) ?? 0, height_source: "condition" };
}

/**
 * The height, in feet, that a wall (surface_area) measurement is quantified
 * at: its own when it states one (0 included), else its condition's.
 */
export function wallHeightFt(shape, cond) {
  return resolveWallHeight(shape, cond).height_ft;
}

/**
 * Price one shape against one sheet's scale.
 *
 * @returns {{ area_sf?: number, perimeter_lf?: number, count?: number,
 *             plan_lf?: number, vertical_lf?: number }}
 */
export function priceShape(shape, dims, feetPerPx, cond) {
  const pts = toPixels(shape.verts_norm, dims);
  const u = Number(feetPerPx);

  if (shape.measure_role === "count") return { count: 1 };

  // A sheet with no scale yet has measured NOTHING. Pricing at 0 ft/px wrote
  // a cached 0 that reads as "measured, and it is zero" -- which the load
  // heal then trusts and never fixes. Leave it unpriced instead: the summers
  // still read it as 0, and setting the scale (or the load heal) prices it.
  if (!(Number.isFinite(u) && u > 0)) return {};

  if (shape.measure_role === "surface_area") {
    const h = wallHeightFt(shape, cond);
    const LF = runLength(pts) * u;
    return { area_sf: +(LF * h).toFixed(2), perimeter_lf: +LF.toFixed(2) };
  }

  if (shape.measure_role === "linear") {
    // A run's length is what the material actually travels: the plan (2D)
    // trace PLUS its vertical legs (a home run drops 8 ft to the panel, rises
    // 2 ft to a box). `perimeter_lf` stays the TOTAL so every summer, report
    // and export keeps reading one number; `plan_lf` and `vertical_lf` ride
    // beside it only when a vertical exists, so a flat run's record is
    // byte-for-byte what it always was.
    const plan = runLength(pts) * u;
    const { rise, drop } = linearVerticalFt(shape, cond);
    const vert = rise + drop;
    const LF = plan + vert;
    const tIn = Number(cond?.thickness_in) || 0;
    return {
      perimeter_lf: +LF.toFixed(2),
      area_sf: tIn > 0 ? +((LF * tIn) / 12).toFixed(2) : 0,
      ...(vert > 0 ? { plan_lf: +plan.toFixed(2), vertical_lf: +vert.toFixed(2) } : {}),
    };
  }

  // floor_area / deduct. A shape carrying `verts_norm_voids` (a reconciled
  // Cut Out) nets its void(s) out of area and adds their boundary into
  // perimeter, so a later rescale or drag still prices the ACTUAL clipped
  // geometry rather than silently reverting to the un-voided outer ring.
  const voidsPx = (shape.verts_norm_voids || []).map((ring) => toPixels(ring, dims));
  const met = voidsPx.length ? ringWithVoidsMetrics(pts, voidsPx) : ringMetrics(pts);
  return {
    area_sf: +(met.area * u * u).toFixed(2),
    perimeter_lf: +(met.perim * u).toFixed(2),
  };
}

/**
 * True when the shape is missing the number its role feeds the summers, and
 * carries enough vertices to price honestly (a malformed ring stays unpriced
 * rather than guessed).
 */
export function needsMetrics(shape) {
  const c = shape.computed || {};
  const n = shape.verts_norm?.length || 0;
  switch (shape.measure_role) {
    case "count":
      return c.count == null;
    case "floor_area":
    case "deduct":
      return c.area_sf == null && n >= 3;
    case "surface_area":
      // a wall stated at height 0 measures 0 SF -- that is a number, not a
      // gap, and must not be re-priced at some other height on load
      return (c.area_sf == null || c.perimeter_lf == null) && n >= 2;
    case "linear":
      return c.perimeter_lf == null && n >= 2;
    default:
      return false;
  }
}

/**
 * A one-line human description of what a shape measures -- the canvas readout
 * and the agent API's `describe` both render from this, so the two can never
 * quote different numbers.
 */
export function describeShape(shape, cond, fmt = {}) {
  const tag = cond?.finish_tag || "(untagged)";
  const c = shape.computed || {};
  const n2 = fmt.n2 || ((v) => (Number(v) || 0).toFixed(2));
  const area = n2(c.area_sf || 0);
  const lf = n2(c.perimeter_lf || 0);
  switch (shape.measure_role) {
    case "count":
      return `${tag} - ${c.count || 1} EA`;
    case "deduct":
      return `${tag} - -${area} SF deduct`;
    case "surface_area": {
      // quote the height the area was priced at, and say whose it is
      const { height_ft: h, height_source } = resolveWallHeight(shape, cond);
      const whose = height_source === "override" ? "own height" : "condition height";
      return `${tag} - ${area} SF wall (${lf} LF x ${n2(h)} ft, ${whose})`;
    }
    case "linear":
      return `${tag} - ${lf} LF${Number(c.area_sf) > 0 ? ` - ${area} SF border` : ""}`;
    default:
      return `${tag} - ${area} SF`;
  }
}
