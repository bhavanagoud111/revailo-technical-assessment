import test from "node:test";
import assert from "node:assert/strict";
import { repriceSheet, shapesAffectedByRecalibration } from "../src/recalibrate.js";
import { priceShape } from "../src/pricing.js";

const dims = { w: 1000, h: 1000 };
const conditions = [
  { id: "c-floor", finish_tag: "LVT-1" },
  { id: "c-wall", finish_tag: "P-2", height_ft: 9 },
  { id: "c-base", finish_tag: "RB-1", thickness_in: 6 },
];

const price = (s, fpp) =>
  ({ ...s, computed: priceShape(s, dims, fpp, conditions.find((c) => c.id === s.condition_id)) });

const floor = () => price({
  id: "f", sheet_id: "A101", condition_id: "c-floor", measure_role: "floor_area",
  verts_norm: [[0, 0], [0.2, 0], [0.2, 0.1], [0, 0.1]],
}, 0.1);

const wall = () => price({
  id: "w", sheet_id: "A101", condition_id: "c-wall", measure_role: "surface_area",
  verts_norm: [[0, 0], [0.3, 0]],
}, 0.1);

const counted = () => price({
  id: "n", sheet_id: "A101", condition_id: "c-base", measure_role: "count",
  verts_norm: [[0.5, 0.5]],
}, 0.1);

test("geometry does not move when the scale changes", () => {
  const before = floor();
  const [after] = repriceSheet([before], dims, 0.2, conditions);
  assert.deepEqual(after.verts_norm, before.verts_norm);
});

test("doubling the scale quadruples a plan area", () => {
  const [after] = repriceSheet([floor()], dims, 0.2, conditions);
  assert.equal(after.computed.area_sf, 800);
  assert.equal(after.computed.perimeter_lf, 120);
});

test("a wall's area follows its length, which is linear in the scale", () => {
  const [after] = repriceSheet([wall()], dims, 0.2, conditions);
  assert.equal(after.computed.perimeter_lf, 60);
  assert.equal(after.computed.area_sf, 540);
});

test("a count is not a dimension and survives recalibration untouched", () => {
  const before = counted();
  const [after] = repriceSheet([before], dims, 0.2, conditions);
  assert.equal(after, before);
  assert.deepEqual(after.computed, { count: 1 });
});

test("recalibrating back gives the original numbers", () => {
  const before = floor();
  const [mid] = repriceSheet([before], dims, 0.2, conditions);
  const [back] = repriceSheet([mid], dims, 0.1, conditions);
  assert.deepEqual(back.computed, before.computed);
});

test("shapesAffectedByRecalibration names the dimensional work on one sheet", () => {
  const shapes = [floor(), wall(), counted(),
    { ...floor(), id: "other", sheet_id: "A102" }];
  const hit = shapesAffectedByRecalibration(shapes, "A101");
  assert.deepEqual(hit.map((s) => s.id).sort(), ["f", "w"]);
});

// -- the scale we are coming FROM must not change the answer ---------------
// The API always passes the previous scale. These pin that knowing it does
// not take a different (and wrong) route to the numbers.

test("knowing the previous scale still quadruples a plan area", () => {
  const [after] = repriceSheet([floor()], dims, 0.2, conditions, 0.1);
  assert.equal(after.computed.area_sf, 800);
  assert.equal(after.computed.perimeter_lf, 120);
});

test("a linear run's vertical legs are stated feet and do not scale", () => {
  const conds = [{ id: "c-run", finish_tag: "EMT", rise_ft: 2, drop_ft: 8, thickness_in: 6 }];
  const run = { id: "r", sheet_id: "A101", condition_id: "c-run", measure_role: "linear",
    verts_norm: [[0, 0], [0.4, 0]] };
  const before = { ...run, computed: priceShape(run, dims, 0.1, conds[0]) };
  assert.equal(before.computed.perimeter_lf, 50); // 40 plan + 10 vertical
  const [after] = repriceSheet([before], dims, 0.2, conds, 0.1);
  assert.equal(after.computed.plan_lf, 80);
  assert.equal(after.computed.vertical_lf, 10);
  assert.equal(after.computed.perimeter_lf, 90);
  assert.equal(after.computed.area_sf, 45); // 90 LF x 6 in
});

test("whatever route it takes, a reprice equals pricing from scratch", () => {
  const shapes = [floor(), wall()];
  for (const prev of [null, 0.1, 0.37]) {
    const out = repriceSheet(shapes, dims, 0.0731, conditions, prev);
    for (const s of out) {
      const cond = conditions.find((c) => c.id === s.condition_id);
      assert.deepEqual(s.computed, priceShape(s, dims, 0.0731, cond), `prev=${prev} ${s.id}`);
    }
  }
});

test("many recalibrations in a row do not drift", () => {
  let shapes = [floor(), wall()];
  let prev = 0.1;
  for (const f of [0.0731, 0.3, 0.0123, 0.2, 0.1]) {
    shapes = repriceSheet(shapes, dims, f, conditions, prev);
    prev = f;
  }
  assert.deepEqual(shapes[0].computed, floor().computed);
  assert.deepEqual(shapes[1].computed, wall().computed);
});

test("a cut-out's frozen pre-cut snapshot is repriced with the sheet", () => {
  const uncut = {
    id: "p", sheet_id: "A101", condition_id: "c-floor", measure_role: "floor_area",
    verts_norm: [[0, 0], [0.2, 0], [0.2, 0.2], [0, 0.2]],
  };
  const voids = [[[0.05, 0.05], [0.1, 0.05], [0.1, 0.1], [0.05, 0.1]]];
  const parent = price({ ...uncut, verts_norm_voids: voids }, 0.1);
  const cut = price({
    id: "d", sheet_id: "A101", condition_id: "c-floor", measure_role: "deduct",
    verts_norm: voids[0], cuts_shape_id: "p",
  }, 0.1);
  cut.origin = { method: "cutout_v1", cuts_shape_id: "p",
    parent_prev: { verts_norm: uncut.verts_norm, computed: price(uncut, 0.1).computed } };

  const out = repriceSheet([parent, cut], dims, 0.2, conditions, 0.1);
  const snap = out.find((s) => s.id === "d").origin.parent_prev;
  assert.deepEqual(snap.computed, price(uncut, 0.2).computed);
  assert.equal(snap.computed.area_sf, 1600);
});
