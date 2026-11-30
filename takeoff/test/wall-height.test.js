// The per-wall height feature, stated as the contract an estimator relies on.
//
// A wall (surface_area) is a traced LENGTH; its area is length x height. The
// height is the wall's own when it states one -- 0 included -- and otherwise
// its condition's, live. Every test below is one sentence of that contract.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { priceShape, describeShape, resolveWallHeight, needsMetrics } from "../src/pricing.js";
import {
  copyShape, pasteShapes, duplicateShape, setWallHeight, clearWallHeight,
  changeConditionHeight, reassignCondition,
} from "../src/editing.js";
import { repriceSheet } from "../src/recalibrate.js";
import {
  buildTakeoffDocument, parseTakeoffDocument, healDocument, toJson, fromJson,
} from "../src/document.js";
import { rollUpConditions, measurementBreakdown } from "../src/rollup.js";
import { wallScheduleToCsv } from "../src/exportCsv.js";
import { Session, UserError } from "../src/api.js";
import { M_PER_FT } from "../src/units.js";

const here = dirname(fileURLToPath(import.meta.url));
const demo = () => JSON.parse(readFileSync(join(here, "../fixtures/demo-project.json"), "utf8"));

// 10 px per foot on A101, 5 px per foot on A102.
const sheetA = { sheet_id: "A101", dims: { w: 1000, h: 1000 }, feet_per_px: 0.1 };
const sheetB = { sheet_id: "A102", dims: { w: 1000, h: 1000 }, feet_per_px: 0.2 };
const conditions = [
  { id: "c-wall", finish_tag: "P-2", height_ft: 9 },
  { id: "c-tall", finish_tag: "P-9", height_ft: 14 },
];
const condOf = (s) => conditions.find((c) => c.id === s.condition_id);

/** A 30 ft wall on A101, priced. */
const wall = (over = {}) => {
  const s = {
    id: "w", sheet_id: "A101", condition_id: "c-wall", measure_role: "surface_area",
    verts_norm: [[0.1, 0.1], [0.4, 0.1]], ...over,
  };
  return { ...s, computed: priceShape(s, sheetA.dims, sheetA.feet_per_px, condOf(s)) };
};

// -- the resolution rule ----------------------------------------------------

test("a wall with no height of its own takes its condition's", () => {
  assert.deepEqual(wall().computed, { area_sf: 270, perimeter_lf: 30 });
  assert.deepEqual(resolveWallHeight(wall(), conditions[0]),
    { height_ft: 9, height_source: "condition" });
});

test("a wall's own height overrides its condition's", () => {
  const w = wall({ height_source: "override", height_ft: 4.5 });
  assert.equal(w.computed.area_sf, 135);
  assert.equal(w.computed.perimeter_lf, 30);
});

test("a stated height of zero is zero wall area, and the length still counts", () => {
  const w = wall({ height_source: "override", height_ft: 0 });
  assert.equal(w.computed.area_sf, 0);
  assert.equal(w.computed.perimeter_lf, 30);
  assert.deepEqual(resolveWallHeight(w, conditions[0]), { height_ft: 0, height_source: "override" });
});

test("a zero-height wall is measured, not missing: load does not 'heal' it", () => {
  const w = wall({ height_source: "override", height_ft: 0 });
  assert.equal(needsMetrics(w), false);
  const { shapes, healed } = healDocument({ sheets: [sheetA], conditions, shapes: [w] });
  assert.equal(healed, 0);
  assert.equal(shapes[0].computed.area_sf, 0);
});

test("'follows its condition' ignores a stale height_ft left on the record", () => {
  const w = wall({ height_source: "condition", height_ft: 3 });
  assert.equal(w.computed.area_sf, 270);
});

// -- set / clear --------------------------------------------------------------

test("setWallHeight accepts 0 and records it as the wall's own", () => {
  const next = setWallHeight(wall(), 0, sheetA, conditions[0]);
  assert.equal(next.height_source, "override");
  assert.equal(next.height_ft, 0);
  assert.equal(next.computed.area_sf, 0);
  assert.equal(next.computed.perimeter_lf, 30);
});

test("clearing puts a wall back on its condition, and is not the same as zero", () => {
  const zero = setWallHeight(wall(), 0, sheetA, conditions[0]);
  const cleared = clearWallHeight(zero, sheetA, conditions[0]);
  assert.equal(cleared.height_source, "condition");
  assert.equal("height_ft" in cleared, false, "a cleared wall carries no height of its own");
  assert.equal(cleared.computed.area_sf, 270);
});

// -- the condition's height ---------------------------------------------------

test("changing the condition's height re-prices walls that follow it and no others", () => {
  const follows = wall({ id: "a" });
  const own = setWallHeight(wall({ id: "b" }), 12, sheetA, conditions[0]);
  const zero = setWallHeight(wall({ id: "c" }), 0, sheetA, conditions[0]);
  const res = changeConditionHeight(conditions, [follows, own, zero], "c-wall", 10, [sheetA]);
  const [a, b, c] = res.shapes;
  assert.equal(a.computed.area_sf, 300);
  assert.equal(b, own, "a wall with its own height is not touched at all");
  assert.equal(c, zero, "a stated zero stays zero");
  assert.equal(c.computed.area_sf, 0);
});

test("a condition height of zero is a height too", () => {
  const res = changeConditionHeight(conditions, [wall()], "c-wall", 0, [sheetA]);
  assert.equal(res.shapes[0].computed.area_sf, 0);
  assert.equal(res.shapes[0].computed.perimeter_lf, 30);
});

// -- copy / paste / duplicate / reassign -------------------------------------

test("a wall's own height travels on copy and paste, 0 included", () => {
  for (const h of [0, 12]) {
    const src = setWallHeight(wall(), h, sheetA, conditions[0]);
    const [made] = pasteShapes([copyShape(src)], sheetA, conditions);
    assert.equal(made.height_source, "override");
    assert.equal(made.height_ft, h);
    assert.equal(made.computed.area_sf, 30 * h);
  }
});

test("a wall that follows its condition still follows it after a paste", () => {
  const [made] = pasteShapes([copyShape(wall())], sheetA, conditions);
  assert.equal(made.height_source, "condition");
  const res = changeConditionHeight(conditions, [made], "c-wall", 10, [sheetA]);
  assert.equal(res.shapes[0].computed.area_sf, 300);
});

test("a paste onto a sheet at another scale re-measures the length, not the height", () => {
  const src = setWallHeight(wall(), 0, sheetA, conditions[0]);
  const [zeroOnB] = pasteShapes([copyShape(src)], sheetB, conditions);
  assert.equal(zeroOnB.computed.perimeter_lf, 60);
  assert.equal(zeroOnB.computed.area_sf, 0);

  const tall = setWallHeight(wall(), 12, sheetA, conditions[0]);
  const [tallOnB] = pasteShapes([copyShape(tall)], sheetB, conditions);
  assert.equal(tallOnB.computed.perimeter_lf, 60);
  assert.equal(tallOnB.computed.area_sf, 720);
  assert.equal(tallOnB.height_ft, 12);
});

test("duplicate keeps the wall's own height", () => {
  const src = setWallHeight(wall(), 0, sheetA, conditions[0]);
  const [made] = duplicateShape(src, sheetA, conditions);
  assert.equal(made.height_ft, 0);
  assert.equal(made.computed.area_sf, 0);
  assert.equal(made.computed.perimeter_lf, 30);
});

test("moving a wall to another condition keeps its own height; a follower takes the new one", () => {
  const own = setWallHeight(wall(), 0, sheetA, conditions[0]);
  const moved = reassignCondition(own, "c-tall", sheetA, conditions);
  assert.equal(moved.computed.area_sf, 0);
  assert.equal(moved.height_ft, 0);
  const follower = reassignCondition(wall(), "c-tall", sheetA, conditions);
  assert.equal(follower.computed.area_sf, 420);
});

test("a same-sheet paste near the edge moves the shape, it does not squash it", () => {
  const nearEdge = wall({ verts_norm: [[0.7, 0.99], [0.99, 0.99]] });
  const [made] = pasteShapes([copyShape(nearEdge)], sheetA, conditions);
  assert.notDeepEqual(made.verts_norm, nearEdge.verts_norm, "still nudged so it is visible");
  assert.equal(made.computed.perimeter_lf, nearEdge.computed.perimeter_lf);
  for (const [x, y] of made.verts_norm) assert.ok(x >= 0 && x <= 1 && y >= 0 && y <= 1);
});

test("a same-sheet paste of a floor near the edge keeps its area", () => {
  const cond = { id: "c-floor", finish_tag: "LVT" };
  const s = { id: "f", sheet_id: "A101", condition_id: "c-floor", measure_role: "floor_area",
    verts_norm: [[0.8, 0.8], [0.995, 0.8], [0.995, 0.995], [0.8, 0.995]] };
  const src = { ...s, computed: priceShape(s, sheetA.dims, sheetA.feet_per_px, cond) };
  const [made] = pasteShapes([copyShape(src)], sheetA, [cond]);
  assert.deepEqual(made.computed, src.computed);
});

// -- recalibration --------------------------------------------------------------

test("recalibrating re-measures the length and keeps a stated height", () => {
  const zero = setWallHeight(wall({ id: "z" }), 0, sheetA, conditions[0]);
  const own = setWallHeight(wall({ id: "o" }), 12, sheetA, conditions[0]);
  const follows = wall({ id: "f" });
  const out = repriceSheet([zero, own, follows], sheetA.dims, 0.2, conditions, 0.1);
  const by = Object.fromEntries(out.map((s) => [s.id, s]));
  assert.deepEqual(by.z.computed, { area_sf: 0, perimeter_lf: 60 });
  assert.deepEqual(by.o.computed, { area_sf: 720, perimeter_lf: 60 });
  assert.deepEqual(by.f.computed, { area_sf: 540, perimeter_lf: 60 });
  assert.equal(by.z.height_ft, 0);
  assert.equal(by.z.height_source, "override");
});

// -- save and load --------------------------------------------------------------

const roundTrip = (shapes) => {
  const text = toJson(buildTakeoffDocument({ sheets: [sheetA], conditions, shapes }));
  return fromJson(text);
};

test("'no height of its own' and 'height zero' survive save and load as different states", () => {
  const zero = setWallHeight(wall({ id: "z" }), 0, sheetA, conditions[0]);
  const cleared = clearWallHeight(setWallHeight(wall({ id: "c" }), 5, sheetA, conditions[0]),
    sheetA, conditions[0]);
  const { doc, notes } = roundTrip([zero, cleared]);
  assert.deepEqual(notes, []);
  const [z, c] = doc.shapes;
  assert.equal(z.height_source, "override");
  assert.equal(z.height_ft, 0);
  assert.equal(c.height_source, "condition");
  assert.equal("height_ft" in c, false);

  // and they still behave differently after the reload
  const res = changeConditionHeight(doc.conditions, doc.shapes, "c-wall", 10, doc.sheets);
  assert.equal(res.shapes[0].computed.area_sf, 0);
  assert.equal(res.shapes[1].computed.area_sf, 300);
});

test("a project with own heights reloads with exactly the same numbers", () => {
  const shapes = [
    wall({ id: "f" }),
    setWallHeight(wall({ id: "z" }), 0, sheetA, conditions[0]),
    setWallHeight(wall({ id: "o" }), 7.25, sheetA, conditions[0]),
  ];
  const before = rollUpConditions(conditions, shapes);
  const { doc } = roundTrip(shapes);
  const { shapes: healed, healed: n } = healDocument(doc);
  assert.equal(n, 0);
  assert.deepEqual(rollUpConditions(doc.conditions, healed), before);
});

// -- files written before the feature ------------------------------------------

test("an old record with no height fields follows its condition and keeps its numbers", () => {
  const legacy = wall();
  delete legacy.height_source;
  const { doc } = parseTakeoffDocument(buildTakeoffDocument({ sheets: [sheetA], conditions, shapes: [legacy] }));
  assert.equal(doc.shapes[0].height_source, "condition");
  assert.deepEqual(doc.shapes[0].computed, legacy.computed);
});

test("an old record with a positive height_ft was priced at it, and keeps it as its own", () => {
  // what an older build wrote: height_ft on the shape, no height_source, area
  // priced as `height_ft || condition`
  const legacy = {
    id: "w", sheet_id: "A101", condition_id: "c-wall", measure_role: "surface_area",
    verts_norm: [[0.1, 0.1], [0.4, 0.1]], height_ft: 12,
    computed: { area_sf: 360, perimeter_lf: 30 },
  };
  const { doc, notes } = parseTakeoffDocument({ sheets: [sheetA], conditions, shapes: [legacy] });
  assert.ok(!notes.some((n) => /height/i.test(n)));
  const [s] = doc.shapes;
  assert.equal(s.height_source, "override");
  assert.equal(s.height_ft, 12);
  assert.deepEqual(s.computed, { area_sf: 360, perimeter_lf: 30 }, "nothing moved on load");
  // and a later condition change does not move it either -- it did not in the old build
  const res = changeConditionHeight(doc.conditions, doc.shapes, "c-wall", 10, doc.sheets);
  assert.equal(res.shapes[0].computed.area_sf, 360);
  // re-pricing it from scratch agrees with what it carried
  const [again] = repriceSheet(doc.shapes, sheetA.dims, sheetA.feet_per_px, doc.conditions);
  assert.deepEqual(again.computed, legacy.computed);
});

test("an old record with height_ft 0 was priced at the condition, and still follows it", () => {
  const legacy = {
    id: "w", sheet_id: "A101", condition_id: "c-wall", measure_role: "surface_area",
    verts_norm: [[0.1, 0.1], [0.4, 0.1]], height_ft: 0,
    computed: { area_sf: 270, perimeter_lf: 30 },
  };
  const { doc } = parseTakeoffDocument({ sheets: [sheetA], conditions, shapes: [legacy] });
  assert.equal(doc.shapes[0].height_source, "condition");
  assert.deepEqual(doc.shapes[0].computed, legacy.computed);
  const [again] = repriceSheet(doc.shapes, sheetA.dims, sheetA.feet_per_px, doc.conditions);
  assert.deepEqual(again.computed, legacy.computed);
});

test("the demo project (an older file) loads without a number moving", () => {
  const raw = demo();
  const before = rollUpConditions(raw.conditions, raw.shapes);
  const { session, notes, healed } = Session.load(raw);
  assert.deepEqual(notes, []);
  assert.equal(healed, 0);
  assert.deepEqual(session.report().conditions, before);
});

test("an 'override' with an unreadable height is reported, not silently guessed", () => {
  const bad = { ...wall(), height_source: "override", height_ft: "tall" };
  const { doc, notes } = parseTakeoffDocument({ sheets: [sheetA], conditions, shapes: [bad] });
  assert.ok(notes.some((n) => /height/i.test(n)));
  assert.equal(doc.shapes[0].height_source, "condition");
});

// -- every report quotes the height the area was priced at ------------------

const reportSet = () => [
  wall({ id: "f", label: "follows" }),
  setWallHeight(wall({ id: "z", label: "zero" }), 0, sheetA, conditions[0]),
  setWallHeight(wall({ id: "o", label: "own" }), 12, sheetA, conditions[0]),
];

test("the readout quotes the wall's own height, 0 included, and says whose it is", () => {
  const [f, z, o] = reportSet();
  assert.match(describeShape(f, conditions[0]), /270\.00 SF wall \(30\.00 LF x 9\.00 ft, condition height\)/);
  assert.match(describeShape(z, conditions[0]), /0\.00 SF wall \(30\.00 LF x 0\.00 ft, own height\)/);
  assert.match(describeShape(o, conditions[0]), /360\.00 SF wall \(30\.00 LF x 12\.00 ft, own height\)/);
});

test("the breakdown's height times length is its area, for every wall", () => {
  const rows = measurementBreakdown(reportSet(), "c-wall", conditions[0]);
  assert.deepEqual(rows.map((r) => [r.h, r.height_source, r.sf]),
    [[9, "condition", 270], [0, "override", 0], [12, "override", 360]]);
  for (const r of rows) assert.equal(r.sf, +(r.lf * r.h).toFixed(2));
});

test("the CSV wall schedule quotes the priced height and its source", () => {
  const lines = wallScheduleToCsv(reportSet(), conditions).split("\n");
  assert.equal(lines[0], "Sheet,Finish,Label,Length LF,Height ft,Wall SF,Height Source");
  assert.equal(lines[1], "A101,P-2,follows,30,9,270,condition");
  assert.equal(lines[2], "A101,P-2,zero,30,0,0,wall");
  assert.equal(lines[3], "A101,P-2,own,30,12,360,wall");
});

test("the CSV wall schedule's height and area agree in metric too", () => {
  const lines = wallScheduleToCsv(reportSet(), conditions, { units: "metric" }).split("\n");
  const [, , , len, h, area] = lines[3].split(",").map(Number);
  assert.ok(Math.abs(len * h - area) < 0.05, `${len} m x ${h} m vs ${area} m2`);
});

// -- the agent tool surface ------------------------------------------------------

const session = () => new Session({
  sheets: [{ ...sheetA }],
  conditions: conditions.map((c) => ({ ...c })),
  shapes: [],
});
const commitWall = (s, extra = {}) => s.commit_measurement({
  sheet_id: "A101", condition_id: "c-wall", measure_role: "surface_area",
  verts_norm: [[0.1, 0.1], [0.4, 0.1]], ...extra,
});

test("api: set_measurement_height accepts 0", () => {
  const s = session();
  const { id } = commitWall(s);
  const res = s.set_measurement_height({ shape_id: id, height: 0 });
  assert.equal(res.computed.area_sf, 0);
  assert.equal(res.height_ft, 0);
  assert.equal(res.height_source, "override");
});

test("api: set_measurement_height takes display units", () => {
  const s = session();
  s.units = "metric";
  const { id } = commitWall(s);
  s.set_measurement_height({ shape_id: id, height: 3 });
  assert.ok(Math.abs(s.shape(id).height_ft - 3 / M_PER_FT) < 1e-9);
});

test("api: a missing, negative or non-numeric height is refused with a UserError", () => {
  const s = session();
  const { id } = commitWall(s);
  for (const height of [undefined, null, "", -1, "abc", NaN]) {
    assert.throws(() => s.set_measurement_height({ shape_id: id, height }), UserError, String(height));
  }
  assert.throws(() => s.set_condition_height({ condition_id: "c-wall" }), UserError);
});

test("api: only a wall takes a height", () => {
  const s = session();
  assert.throws(() => s.commit_measurement({
    sheet_id: "A101", condition_id: "c-wall", measure_role: "linear",
    verts_norm: [[0.1, 0.1], [0.4, 0.1]], height_ft: 3,
  }), UserError);
  const { id } = s.commit_measurement({
    sheet_id: "A101", condition_id: "c-wall", measure_role: "linear",
    verts_norm: [[0.1, 0.1], [0.4, 0.1]],
  });
  assert.throws(() => s.set_measurement_height({ shape_id: id, height: 3 }), UserError);
});

test("api: commit_measurement with height_ft 0 is a zero-area wall", () => {
  const s = session();
  const res = commitWall(s, { height_ft: 0 });
  assert.equal(res.computed.area_sf, 0);
  assert.equal(res.computed.perimeter_lf, 30);
  assert.equal(res.height_source, "override");
});

test("api: list_measurements reports the priced height and its source", () => {
  const s = session();
  const a = commitWall(s).id;
  const b = commitWall(s, { height_ft: 0 }).id;
  const rows = Object.fromEntries(s.list_measurements().map((r) => [r.id, r]));
  assert.equal(rows[a].height_ft, 9);
  assert.equal(rows[a].height_source, "condition");
  assert.equal(rows[b].height_ft, 0);
  assert.equal(rows[b].height_source, "override");
  assert.match(rows[b].describe, /x 0\.00 ft, own height/);
});

test("api: the whole feature through save and load", () => {
  const s = session();
  const follows = commitWall(s).id;
  const zero = commitWall(s, { height_ft: 0 }).id;
  const own = commitWall(s).id;
  s.set_measurement_height({ shape_id: own, height: 12 });
  const cleared = commitWall(s).id;
  s.set_measurement_height({ shape_id: cleared, height: 0 });
  s.clear_measurement_height({ shape_id: cleared });

  s.set_condition_height({ condition_id: "c-wall", height: 10 });
  const areas = () => [follows, zero, own, cleared].map((id) => s.shape(id).computed.area_sf);
  assert.deepEqual(areas(), [300, 0, 360, 300]);

  const before = s.report();
  const { session: again, notes } = Session.load(JSON.parse(JSON.stringify(s.save())));
  assert.deepEqual(notes, []);
  assert.deepEqual(again.report(), before);

  // after the reload the four states still behave as four states
  again.set_condition_height({ condition_id: "c-wall", height: 8 });
  assert.deepEqual([follows, zero, own, cleared].map((id) => again.shape(id).computed.area_sf),
    [240, 0, 360, 240]);
});

test("api: recalibrating keeps the stated heights", () => {
  const s = session();
  const zero = commitWall(s, { height_ft: 0 }).id;
  const own = commitWall(s, { height_ft: 12 }).id;
  s.set_sheet_scale({ sheet_id: "A101", calibrate: { feet: 60, pixels: 300 } }); // 0.2 ft/px
  assert.deepEqual(s.shape(zero).computed, { area_sf: 0, perimeter_lf: 60 });
  assert.deepEqual(s.shape(own).computed, { area_sf: 720, perimeter_lf: 60 });
});

// -- found in review: inputs that are not heights, and a corrupt record ------

test("setWallHeight and changeConditionHeight refuse what is not a height", () => {
  for (const bad of [undefined, null, "", "  ", true, false, [], {}, "abc", -1, NaN, Infinity]) {
    assert.throws(() => setWallHeight(wall(), bad, sheetA, conditions[0]), /height/, JSON.stringify(bad));
    assert.throws(() => changeConditionHeight(conditions, [wall()], "c-wall", bad, [sheetA]), /height/,
      JSON.stringify(bad));
  }
  assert.equal(setWallHeight(wall(), "4", sheetA, conditions[0]).computed.area_sf, 120);
});

test("an unreadable 'override' is re-priced at the condition, so height and area agree", () => {
  const bad = { ...wall(), height_source: "override", height_ft: null,
    computed: { area_sf: 0, perimeter_lf: 30 } };
  const { session, notes } = Session.load({ sheets: [sheetA], conditions, shapes: [bad] });
  assert.ok(notes.some((n) => /re-priced/.test(n)));
  const [row] = session.list_measurements();
  assert.equal(row.height_source, "condition");
  assert.equal(row.computed.area_sf, row.computed.perimeter_lf * row.height_ft);
});
