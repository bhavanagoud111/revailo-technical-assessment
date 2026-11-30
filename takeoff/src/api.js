// The agent-facing tool surface.
//
// This is the same engine the canvas drives, exposed as a small set of named
// operations with validated arguments and JSON-serializable results, so an
// assistant can do a takeoff without a browser. Two rules:
//
//   - every operation is total: it either does the whole thing or throws a
//     UserError naming what the caller has to change;
//   - what an operation reports is what the canvas would show. If the two can
//     disagree, the operation is wrong.

import { priceShape, describeShape, resolveWallHeight } from "./pricing.js";
import { heightInputToFeet } from "./units.js";
import { isRole } from "./model.js";
import { repriceSheet } from "./recalibrate.js";
import { rollUpConditions, rollUpBySheet, grandTotals } from "./rollup.js";
import { setWallHeight, clearWallHeight, changeConditionHeight, duplicateShape } from "./editing.js";
import { buildTakeoffDocument, parseTakeoffDocument, healDocument } from "./document.js";
import { scaleFromLabel, scaleFromCalibration, scaleFromRatio, describeScale } from "./scale.js";
import { mintId } from "./model.js";

/** A height argument as feet: finite and >= 0 (0 is a height), else a UserError. */
function heightArgToFeet(value, units, what) {
  if (value === undefined || value === null || value === "" || typeof value === "boolean") {
    throw new UserError(`Provide ${what}.`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new UserError(`${what[0].toUpperCase()}${what.slice(1)} must be a finite, non-negative number.`);
  }
  return heightInputToFeet(n, units);
}

/** The height fields every wall report carries: what it was priced at, and whose. */
const wallHeightReport = (shape, cond) =>
  shape.measure_role === "surface_area" ? resolveWallHeight(shape, cond) : {};

export class UserError extends Error {}

/** An in-memory project the tools operate on. */
export class Session {
  constructor(init = {}) {
    this.projectName = init.projectName || "";
    this.units = init.units === "metric" ? "metric" : "imperial";
    this.sheets = init.sheets || [];
    this.conditions = init.conditions || [];
    this.shapes = init.shapes || [];
  }

  sheet(sheetId) {
    const s = this.sheets.find((x) => x.sheet_id === sheetId);
    if (!s) throw new UserError(`No sheet "${sheetId}".`);
    return s;
  }

  condition(conditionId) {
    const c = this.conditions.find((x) => x.id === conditionId);
    if (!c) throw new UserError(`No condition "${conditionId}".`);
    return c;
  }

  shape(shapeId) {
    const s = this.shapes.find((x) => x.id === shapeId);
    if (!s) throw new UserError(`No measurement "${shapeId}".`);
    return s;
  }

  // -- scale ---------------------------------------------------------------

  /**
   * Set a sheet's scale. Exactly one of `label`, `calibrate` or `ratio`.
   * Existing dimensional quantities on that sheet are repriced.
   */
  set_sheet_scale({ sheet_id, label, calibrate, ratio }) {
    const sheet = this.sheet(sheet_id);
    const given = [label, calibrate, ratio].filter((v) => v !== undefined);
    if (given.length !== 1) {
      throw new UserError("Provide exactly one of: label, calibrate, ratio.");
    }
    const resolved =
      label !== undefined ? scaleFromLabel(label)
      : calibrate !== undefined ? scaleFromCalibration(calibrate)
      : scaleFromRatio(ratio);
    if (!resolved) throw new UserError("Could not read that as a drawing scale.");

    const prev = sheet.feet_per_px;
    if (prev === resolved.feet_per_px) {
      return { sheet_id, feet_per_px: prev, changed: false };
    }
    const onSheet = this.shapes.filter((s) => s.sheet_id === sheet_id);
    if (onSheet.some((s) => s.measure_role !== "count" && s.origin?.reviewed === true)) {
      throw new UserError(
        "This sheet carries human-reviewed measurements. Recalibrate it in the canvas.",
      );
    }
    const repriced = repriceSheet(onSheet, sheet.dims, resolved.feet_per_px, this.conditions, prev);
    const byId = new Map(repriced.map((s) => [s.id, s]));
    this.shapes = this.shapes.map((s) => byId.get(s.id) ?? s);

    sheet.feet_per_px = resolved.feet_per_px;
    sheet.scale_source = resolved.source;
    sheet.scale_confirmed = true;
    return {
      sheet_id,
      feet_per_px: resolved.feet_per_px,
      scale_source: resolved.source,
      standard_label: describeScale(resolved.feet_per_px),
      repriced: repriced.length,
      changed: true,
    };
  }

  // -- measurements --------------------------------------------------------

  commit_measurement({ sheet_id, condition_id, measure_role, verts_norm, label, height_ft }) {
    const sheet = this.sheet(sheet_id);
    const cond = this.condition(condition_id);
    if (!isRole(measure_role)) {
      throw new UserError(`Unknown measure_role "${measure_role}".`);
    }
    if (!Array.isArray(verts_norm) || verts_norm.length < 1) {
      throw new UserError("verts_norm must carry at least one vertex.");
    }
    // `height_ft` is a wall's own height, in FEET (0 included). Omitted or
    // null, the wall follows its condition.
    const hasOwn = height_ft !== undefined && height_ft !== null;
    if (hasOwn && measure_role !== "surface_area") {
      throw new UserError("Only a wall (surface_area) measurement carries a height.");
    }
    const ownFt = hasOwn ? heightArgToFeet(height_ft, "imperial", "a wall height in feet") : null;
    const shape = {
      id: mintId("shp"),
      sheet_id,
      condition_id,
      measure_role,
      verts_norm,
      ...(label ? { label } : {}),
      ...(measure_role === "surface_area"
        ? (hasOwn ? { height_ft: ownFt, height_source: "override" } : { height_source: "condition" })
        : {}),
      origin: { method: "agent_v1", actor: "agent", reviewed: false },
    };
    shape.computed = priceShape(shape, sheet.dims, sheet.feet_per_px, cond);
    this.shapes.push(shape);
    return { id: shape.id, computed: shape.computed, ...wallHeightReport(shape, cond) };
  }

  /**
   * Set one wall's own height, in the project's display units. 0 is a
   * height: it means this wall is measured for its length but carries no
   * wall area. To put a wall back on its condition, clear it instead.
   */
  set_measurement_height({ shape_id, height }) {
    const shape = this.shape(shape_id);
    const sheet = this.sheet(shape.sheet_id);
    const cond = this.condition(shape.condition_id);
    if (shape.measure_role !== "surface_area") {
      throw new UserError("Only a wall (surface_area) measurement carries a height.");
    }
    const feet = heightArgToFeet(height, this.units, "a wall height");
    const next = setWallHeight(shape, feet, sheet, cond);
    this.shapes = this.shapes.map((s) => (s.id === shape_id ? next : s));
    return { id: shape_id, computed: next.computed, ...wallHeightReport(next, cond) };
  }

  /** Put a wall back on its condition's height. */
  clear_measurement_height({ shape_id }) {
    const shape = this.shape(shape_id);
    const sheet = this.sheet(shape.sheet_id);
    const cond = this.condition(shape.condition_id);
    if (shape.measure_role !== "surface_area") {
      throw new UserError("Only a wall (surface_area) measurement carries a height.");
    }
    const next = clearWallHeight(shape, sheet, cond);
    this.shapes = this.shapes.map((s) => (s.id === shape_id ? next : s));
    return { id: shape_id, computed: next.computed, ...wallHeightReport(next, cond) };
  }

  /**
   * Change a condition's default wall height, in display units. Every wall
   * of that condition that follows it re-prices; walls with a height of
   * their own do not move.
   */
  set_condition_height({ condition_id, height }) {
    this.condition(condition_id);
    const feet = heightArgToFeet(height, this.units, "a condition height");
    const res = changeConditionHeight(this.conditions, this.shapes, condition_id, feet, this.sheets);
    this.conditions = res.conditions;
    this.shapes = res.shapes;
    return { condition_id, height_ft: feet };
  }

  duplicate_measurement({ shape_id }) {
    const shape = this.shape(shape_id);
    const sheet = this.sheet(shape.sheet_id);
    const made = duplicateShape(shape, sheet, this.conditions);
    this.shapes.push(...made);
    return { ids: made.map((s) => s.id) };
  }

  /** Everything the canvas would show about the measurements on a sheet. */
  list_measurements({ sheet_id } = {}) {
    const condById = new Map(this.conditions.map((c) => [c.id, c]));
    return this.shapes
      .filter((s) => (sheet_id ? s.sheet_id === sheet_id : true))
      .map((s) => {
        const cond = condById.get(s.condition_id);
        return {
          id: s.id,
          sheet_id: s.sheet_id,
          finish_tag: cond?.finish_tag,
          measure_role: s.measure_role,
          label: s.label,
          computed: s.computed,
          // the height the wall was priced at, and whether it is the wall's
          // own ("override") or its condition's
          ...wallHeightReport(s, cond),
          describe: describeShape(s, cond),
        };
      });
  }

  // -- reporting -----------------------------------------------------------

  report() {
    const rows = rollUpConditions(this.conditions, this.shapes);
    return {
      project_name: this.projectName,
      units: this.units,
      conditions: rows,
      by_sheet: rollUpBySheet(this.conditions, this.shapes),
      totals: grandTotals(rows),
    };
  }

  // -- persistence ---------------------------------------------------------

  save() {
    return buildTakeoffDocument({
      projectName: this.projectName,
      units: this.units === "metric" ? "metric" : undefined,
      sheets: this.sheets,
      conditions: this.conditions,
      shapes: this.shapes,
    });
  }

  static load(raw) {
    const { doc, notes } = parseTakeoffDocument(raw);
    const { shapes, healed } = healDocument(doc);
    const session = new Session({
      projectName: doc.project_name,
      units: doc.units,
      sheets: doc.sheets,
      conditions: doc.conditions,
      shapes,
    });
    return { session, notes, healed };
  }
}
