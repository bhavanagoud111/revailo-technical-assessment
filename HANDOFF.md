# Handoff

## Summary

**Takeoff (A).** Per-wall height was half-built: the record shape (`height_source`)
was defined, but pricing treated a stated 0 as "use the condition", saving dropped
`height_source`, copy/paste dropped a 0 height, and every report quoted the condition's
height. I finished the feature end to end. I also fixed four defects that predate it, each
of which put a wrong number in front of a buyer: recalibration scaled floor areas
linearly instead of by the square of the scale, imported `1:R` scales were 2× off, a
cut-out's restore snapshot was never re-priced, and a same-sheet paste near the sheet
edge squashed the copy.

**CAD (B).** `PreviewSession` accumulated transforms, committed twice what it showed,
put the wrong state on the undo stack, and left downstream arrays stale on cancel. I
rewrote it to the contract. Under it, the Array had separate defects: zero-element
arrays kept their old answer, a moved base was ignored when the array also moved, polar
divided by zero, and the circular array read its axis in the wrong frame.

Both supplied suites were green when I started and are green now. Takeoff went from 98
to 147 tests and CAD from 75 to 119. Every new test was run against the original code:
for CAD, 29 of the 38 new tests fail there. For takeoff, all the new scale and
recalibration tests fail there, and the wall-height file can't load at all on the old
code because the old code has no `resolveWallHeight`.

## Findings

### Assessment A — takeoff

> **A1. Recalibration through the API halved a floor area instead of quartering it.**
> **How I found it:** `repriceSheet` has a "fast path" that multiplies cached numbers by
> `new/old`. An area scales by the square of that ratio. The supplied test passes no
> previous scale, so it never runs the fast path. The API always passes the previous
> scale, so the API always runs it.
> **How I confirmed it:** I loaded the demo and changed A101 from 1/8" to 1/4". The lobby
> floor went 1256.64 → 628.32 SF. It should be 314.16. The fast path also scaled linear
> runs' stated vertical legs, left `plan_lf`/`vertical_lf` stale, and lost precision
> with each recalibration because it rescaled rounded numbers.

> **A2. Imported ratio scales were 2× too large.**
> **How I found it:** `scaleFromRatio` divides by `PT_PER_IN` (72). The standard table's
> `ratio()` divides by `PX_PER_IN` (72 × RENDER_SCALE = 144).
> **How I confirmed it:** `scaleFromRatio(50)` gave 0.05787 ft/px and the picker's "1:50"
> gave 0.02894, so lengths came out at 2× and areas at 4×. A hand calculation (a 10 m
> wall at 1:50 is 7.874 paper inches, which is 1133.9 px) agrees with the picker. That
> calculation is now a test.

> **A3. Recalibration left a cut-out's frozen pre-cut snapshot at the old scale.**
> **How I found it:** The comment in `repriceSheet` says the snapshot "holds quantities
> too", but the code only copies it.
> **How I confirmed it:** A test reprices a sheet carrying a reconciled cut-out. The
> snapshot's `area_sf` stayed at the old scale, so deleting the cut-out afterwards would
> have restored the parent with the wrong area.

> **A4. Same-sheet paste/duplicate near the edge changed the copy's quantity.**
> **How I found it:** `pasteShapes` clamped each vertex to 0.999 independently.
> **How I confirmed it:** I duplicated a wall whose end is at x=0.99. The copy came out
> shorter than the original. Floors near a corner lost area the same way.

> **A5. Measurements on a sheet with no scale cached a "measured zero".**
> **How I found it:** `priceShape` uses `Number(feetPerPx) || 0`, so it wrote
> `area_sf: 0`. `needsMetrics` treats 0 as a real measurement, so the load heal never
> priced the shape once the sheet had a scale. That's the "measured zero vs gap" rule
> from the brief, broken.
> **How I confirmed it:** Test: draw on an unscaled sheet, then save the file and give
> the sheet a scale outside the session. On reload the old code reported 0; it now heals.

> **A6 (feature). A stated wall height of 0 fell back to the condition's height
> everywhere.** `wallHeightFt` used `own || cond`. The breakdown used
> `Number(s.height_ft) || ...`. `needsMetrics` used `!c.area_sf`, so a zero-height wall
> was "unpriced" and the load heal re-priced it. The API rejected 0 outright
> (`if (!height)`). `copyShape`/`pasteShapes` dropped it (`shape.height_ft ? … : {}`).

> **A7 (feature). "No height of its own" and "height 0" were the same record.**
> `clearWallHeight` wrote `height_ft: 0`. `SHAPE_KEYS` didn't include `height_source`, so
> a save/load erased which state a wall was in.

> **A8 (feature). Reports quoted the condition's height beside an area priced at the
> wall's.** This was true of the CSV wall schedule, `list_measurements`, and the
> breakdown. `describeShape` ignored `height_source`.

> **A9 (feature). A wall with its own height still went through re-pricing when its
> condition's height changed.** The result was right only because of `own || cond`,
> which was the bug in A6.

### Assessment B — CAD

> **B1. Preview accumulated, double-committed, and its undo step undid the wrong thing.**
> `set_transform` composed onto the already-previewed placement, so `move(10)` twice
> showed x=20. `commit` composed again, giving x=30. The transaction was opened after
> the preview had already changed the document, so `undo` went back to the preview
> (x=20), not to the start. I reproduced all of this with a probe script before
> changing anything.

> **B2. Cancel left downstream objects stale.** I previewed a move of an array's base
> and then cancelled. The array's `PlacementList` still showed the moved positions,
> because nothing recomputed. Preview writes also left "Placement" entries in proxies'
> change lists (see B4 for why that matters).

> **B3. A single object and a list containing it behaved differently.** A non-list
> argument skipped `get_group_contents`, so `begin_preview(group)` selected only the
> group while `begin_preview([group])` selected the group and its contents.

> **B4. An Array ignored a moved base whenever its own placement also changed.**
> `execute` skips the rebuild when only `Placement` appears in its change list. A base
> moving never shows up in the array's list. So moving base and array in one recompute,
> which is exactly what a preview or a selection move does, left every element where the
> old base had been. Probe: base z → 7 and array x → 100 together gave elements at z=0.

> **B5. A computed zero was not published.** `buildShape` was guarded by
> `if placements:`. Setting `NumberX = 0` left `Count` 3, `PlacementList` 3 entries and
> 3 children in the shape. An array whose `Base` was cleared kept its old answer too.

> **B6. polar_placements:** `number == 0` returned the base, so `Count` was 1.
> `number == 1` with a partial angle raised `ZeroDivisionError`.

> **B7. The circular array read its axis in the wrong frame.** It used
> `rotate(..., comp=False)` with the centre converted into the local frame but the axis
> left alone. With the base rotated 90° about X, the rings came out in the XZ plane. With
> an identity base, which is the case the supplied tests use, the two frames agree, so
> nothing caught it.

> **B8. `Array.onDocumentRestored` didn't chain up.** It returned early on the common
> path. Its own base-class docstring says every override must chain on every path.
> Without it, the change list from the session that saved the file survived a reopen.
> `copyObject` makes a shallow copy of the proxy, so an un-recomputed change list was also
> *shared* between an object and its copy. `Wire.attach` had the same sharing problem.

> **B9. `is_closed_edge` ignored `Closed`.** It said the last index of an open wire was a
> closing edge, which contradicts its own docstring.

### Found in a second, independent review pass

After finishing, I had both packages audited against the brief by a reviewer that
hadn't seen my reasoning (see AI and tools). It reproduced these, and I fixed each one
with a test:

> **R1 (takeoff).** `setWallHeight` / `changeConditionHeight` coerced `""`, `null` and
> `false` to a height of 0 (and `true` to 1) through `Number()`, quietly zeroing walls.
> The API layer refused them, but the editing layer underneath didn't.

> **R2 (takeoff).** A wall saved as `"override"` with an unreadable `height_ft` kept
> its cached area while reporting the condition's height. Its cache is now dropped on
> load, so it heals at the condition height, with a load note saying so.

> **R3 (takeoff).** `rollUpConditions` billed a negative multiplier as negative
> quantities when a record had skipped the load repair.

> **R4 (CAD).** With recomputes frozen, `cancel` restored *every* proxy's change list
> to its pre-session value. That erased an unrelated edit made during the session, and
> a later recompute showed a stale shape. Cancel now only removes the `Placement`
> entries the preview itself added, and only on its targets.

> **R5 (CAD).** `commit` called `openTransaction` even when the caller already had a
> transaction open, discarding the caller's undo step. It now joins the open one.

> **R6 (CAD).** A circular array with an `AxisReference` passed the reference's global
> position into a function that reads the centre relative to the base, so the rings
> turned about the wrong point. Polar was unaffected.

> **R7 (CAD, smaller).**
> * `scale()` moved a group's own placement, which Move and Rotate don't.
> * A circular array with a null axis raised during recompute.
> * A polar array with `Angle = -360` put its last element on top of the first.

One review claim I checked and rejected: that a legacy `height_ft: "0"` should be an
override. Old builds computed `Number(height_ft) || condition`, and `Number("0")` is 0,
which is falsy. So old builds priced it at the condition height, which is how it's read
now.

## Root causes

* **A1, A3 and B4 share one root cause: a cache treated as if it were the source of
  truth.** The fast path assumed every cached quantity is linear in the scale. B4
  assumed an array's inputs are only its own properties. The snapshot was treated as
  inert data. In each case the fix is to re-derive from the real inputs.
* **A5, A6 and B5/B6 share one root cause: truthiness standing in for presence.**
  `x || fallback`, `!c.area_sf` and `if placements:` all read 0 as "absent".
  Engine-wide, the brief's rule is that zero is an answer. These are the places that
  didn't follow it.
* **A7 and A8 come from a half-applied schema change.** `height_source` was added to the
  model and pricing, but not to persistence, copy, or the report surfaces. Each surface
  re-derived the height itself instead of asking one function.
* **B7 is the frames trap from the brief.** It's correct on the identity placement and
  wrong everywhere else.
* **B1/B2 come from preview being written as "apply now and hope to compose it
  later"** instead of "derive from the originals every time".
* **They look alike but aren't the same: A2 versus A1.** A2 is a units slip (points
  versus pixels) at one input door. A1 is a modelling error in how cached quantities
  respond to scale. Both change numbers on recalibration, but fixing one doesn't touch
  the other.

## Feature implementation

**Assessment A: per-wall height**

* **Already in place:** the `height_source` / `height_ft` record shape in `model.js`;
  `setWallHeight` (correct apart from the pricing it called); API stubs for set/clear.
* **What I implemented:** one rule, `ownWallHeightFt` / `resolveWallHeight` in
  `pricing.js`.
  * `"override"` → `height_ft`, including 0.
  * `"condition"` → the condition's height (any stale `height_ft` is ignored).
  * Absent (legacy) → interpreted the way old builds priced it: a positive `height_ft`
    was an override, and anything else followed the condition.
* **Parts of the system it had to reach, and why each one:**
  * **Pricing**, where area is computed.
  * **`needsMetrics`**, so a 0 SF wall isn't treated as unpriced.
  * **Editing:**
    * `clearWallHeight` removes `height_ft`.
    * `changeConditionHeight` leaves own-height walls untouched.
    * Copy and paste carry the height state.
  * **Recalibration:** it already re-prices through `priceShape`, so stated heights
    survive (tested).
  * **Document:**
    * `height_source` is saved.
    * Walls are normalised on load.
    * An unreadable `"override"` gets a load note instead of a silent substitution.
  * **Rollup breakdown, CSV wall schedule, `describeShape` and API
    `list_measurements`:** these all report the priced height and whose it is.
    * The CSV gets an *appended* `Height Source` column (`wall`/`condition`), because
      the file's columns are append-only.
  * **API:** validation, plus accepting 0 and display units.
* **Not implemented:** an API operation to reassign a measurement's condition.
  `reassignCondition` exists in `editing.js` and is tested, but the agent surface has no
  tool for it.

**Assessment B: previewable placement**

* **Already in place:** the class skeleton, move/rotate helpers, the selection call and
  the active/ended state.
* **What I implemented:**
  * Every shown placement is `transform * original`, and the session remembers exactly
    what it showed.
  * `commit` writes the originals back, recomputes, opens one transaction, writes the
    remembered shown values and recomputes. The undo step is therefore the pre-session
    state.
  * `cancel` writes the originals back, recomputes, and restores every proxy's
    `props_changed` to what it was when the session opened (downstream objects
    included).
  * The selection is resolved exactly like Move/Rotate: groups expanded, a group's own
    placement not transformed, duplicates dropped.
  * Added `reset()`.
* **Parts of the system it had to reach, and why each one:**
  * **Array `execute` / `buildShape`.** Without these fixes, "downstream objects are
    correct once the session ends" can't hold (B4, B5).
  * **`onDocumentRestored` / `attach`.** The change-tracking state has to be trustworthy
    for cancel to leave nothing behind (B8).
* **Not implemented:**
  * **A Scale preview.** A non-uniform scale isn't a placement, and Scale edits Wire
    points, so it needs a different mechanism (a snapshot of `Points`). The brief's
    "Move, Rotate and Scale" intro lists it, but the owed-behaviour bullets don't.
  * **Copy-mode preview.**

## Changes made

**Takeoff**

* **Correctness of quantities (pre-existing):**
  * `scale.js`: `scaleFromRatio` now goes through `ratio()`.
  * `recalibrate.js`: always re-prices from geometry, and re-prices `parent_prev`.
  * `pricing.js`: an unscaled sheet gives `{}` instead of zeros.
  * `editing.js`: same-sheet paste moves the whole shape.
* **The feature:**
  * The resolution rule (`pricing.js`).
  * Set/clear/copy/condition-change (`editing.js`).
  * Persistence and legacy normalisation (`document.js`).
  * Report surfaces (`rollup.js`, `exportCsv.js`, `pricing.js`'s `describeShape`,
    `api.js`).
  * The model prose (`model.js`).
* **Changes I wasn't asked to make:**
  * The readout string changed from `(30.00 LF x 9.00 ft)` to
    `(30.00 LF x 9.00 ft, condition height)`.
  * The CSV gained a trailing column.
  * `commit_measurement` now rejects an unknown `measure_role`, and rejects `height_ft`
    on a non-wall.
  * Height errors are `UserError` instead of plain `Error`.
  * `repriceSheet` still accepts the previous scale, but doesn't use it.

**CAD**

* **Preview:** `preview.py` (rewritten).
* **Array derived state:**
  * `draftlink.buildShape` always publishes.
  * `Array.execute` always re-derives, and an array with no `Base` publishes empty.
  * `polar_placements` and `circ_placements` handle edge counts.
* **Frames:** `circ_placements` composes on the left about the same pivot.
* **Change tracking:** `Array.onDocumentRestored` chains up, and `Wire.attach` clears.
* **Small:** `is_closed_edge` checks `Closed`.
* **Changes I wasn't asked to make:**
  * Arrays no longer take the placement-only shortcut (a correctness-for-speed trade;
    see Assumptions).

## Verification

* **Supplied tests.**
  * *Takeoff:* the supplied tests cover geometry, units, scale tables, basic rollup,
    load/save of the fixture, and the editing happy paths. They don't cover:
    recalibration with a known previous scale, ratio import, zero heights, height
    persistence, or report surfaces.
  * *CAD:* the supplied tests cover kernel algebra, identity-placement arrays and a
    surface-level preview. They don't cover: non-identity frames, zero counts, undo
    contents, downstream state after cancel, or group/singleton parity.
* **Tests I added.**
  * `takeoff/test/wall-height.test.js` (36 tests) states the feature one sentence at a
    time. It covers:
    * zero versus cleared, live through save/load;
    * condition changes after a reload;
    * copy, paste, duplicate and reassign;
    * a cross-scale paste re-measuring length but not height;
    * recalibration keeping heights;
    * three kinds of legacy record (none, positive, zero), each also re-priced from
      scratch to show the interpretation matches the cached numbers;
    * the demo file loading unchanged;
    * "height × length = area" for every report surface, metric included;
    * API validation.
  * `recalibrate.test.js` (+5) pins:
    * squared area with a known previous scale;
    * vertical legs not scaling;
    * "every route equals pricing from scratch";
    * no drift over five recalibrations;
    * snapshot re-pricing.
  * `scale.test.js` (+3) checks that all three scale doors agree, including a hand
    calculation.
  * `pricing.test.js` and `api.test.js` (+1 each) cover the unscaled-sheet gap.
  * `cad/tests/test_preview_contract.py` (24 tests): every bullet of the contract, on a
    deliberately tilted base. Comparisons are *exact* (raw floats and quaternions, no
    tolerance). A committed preview is checked against the immediate `move`/`rotate`
    command on an identical scene.
  * `cad/tests/test_array.py` (+14):
    * zero counts and `Count == len(Shape.Children)` across changes;
    * base and array moved together;
    * a copied proxy isn't shared;
    * a reopen clears change lists;
    * a rotated base's rings match an unrotated base's, and stay in plane;
    * `is_closed_edge`.
* **Manual experiments.** I ran a probe script per assessment before fixing anything
  (results quoted in Findings) and again afterwards. I also ran the new suites against
  the original code: for CAD, 29 of the 38 new tests fail there.
* **Independent calculations:**
  * the 1:50 calibration (A2);
  * 30 ft × 9 ft = 270 SF and the other expected areas, worked by hand from 10 px/ft;
  * 40 ft plan + 10 ft legs at 2× scale = 90 LF and 45 SF of border;
  * a 200×200 px snapshot at 0.2 ft/px = 1600 SF.
* **Not covered by tests:** the legacy note text for an unreadable override is only
  pattern-matched. Nothing exercises the CSV for an unscaled sheet.

## Regressions considered

* **The supplied deep-equal on wall `computed`.** I chose not to store the priced height
  inside `computed` (which would make reports trivially consistent) because it would
  change the saved file's `computed` keys and break existing exact-match consumers.
  Instead, every report resolves through the same function pricing uses, and every
  operation that changes a height input re-prices.
* **The demo file loading.** It loads with no notes, heals nothing, and gives an
  identical report (tested).
* **A legacy wall's numbers moving on load or on the next re-price.** I checked this for
  all three legacy cases, against both the cached value and a fresh re-price.
* **The cost of dropping the recalibration fast path.** Re-pricing is O(vertices),
  the same order as the fast path's loop. I don't believe it was ever the bottleneck,
  but I didn't benchmark a large sheet.
* **CAD: Array always re-deriving.** All supplied array tests pass. The trade is a
  rebuild on placement-only changes. In the stand-in that's harmless; upstream it costs
  some time.
* **CAD: commit's restore-then-reapply** fires `onChanged` twice per object. Proxies
  only record changes, and the recompute clears them, so I've checked this is harmless.
* **CAD: undo and redo across a commit** (tested). I checked that two concurrent
  sessions on one document don't interfere (tested). That's why I rejected holding a
  transaction open for a whole session.

## Unresolved

* **A Scale preview** isn't implemented. It needs a snapshot of Wire `Points`, not
  placements. Estimate: half a day with tests.
* **Takeoff `commit_measurement` with `height_ft`** takes feet, while
  `set_measurement_height` takes display units. I kept the existing argument names. Is
  that inconsistency wanted?
* **Material quantities ignore waste.** Takeoff material quantities come off the
  un-waste-adjusted total, and linear border SF includes vertical legs. I didn't know
  whether either is intended, so I left both. I'd ask an estimator.
* **Two preview sessions over the *same* object.** They aren't coordinated: cancelling
  them in the order they were opened, rather than the reverse, leaves the first
  session's offset in place. Should a second session on an object be refused? About an
  hour once decided.
* **Metric on the agent tool surface.** In a metric project, `list_measurements`
  returns `height_ft` in feet and the `describe` readout is in feet. The CSV is in
  metres, and the API's height *inputs* take display units. Each surface is consistent
  with itself, but I'd ask whether the agent should get display units.

## Assumptions

* **Legacy wall records.** A pre-feature record with a positive `height_ft` is an
  override, because that's how old builds priced it. A record with 0 or no `height_ft`
  follows the condition. The alternative reading is "all legacy walls follow the
  condition", which `model.js` literally said. But it would change the numbers on the
  first condition edit or recalibration for any wall that had its own height, and the
  brief says they must not move. **I'd want this confirmed.**
* **An unreadable `"override"`** (e.g. `height_ft: "tall"`) falls back to the condition,
  with a load note, and keeps its cached numbers until the next re-price. The
  alternative would be refusing the measurement.
* **A sheet with no scale** has unpriced measurements (`computed: {}`), not zeros. The
  roll-up still reads them as 0.
* **CAD Array: polar `number`** counts the base, so 0 means nothing and 1 means the base
  alone. **`NumberCircles` 0** means nothing at all.
* **CAD circular array centre.** It's relative to the base's position. I kept the
  identity-placement behaviour and only fixed the frame. If the team means it to be
  global, like the polar array's centre, that's a one-line change to the pivot. **I'd
  want this confirmed.**
* **A committed zero transform is still one undo step**, since a zero transformation is
  a transformation.

## Confidence

| Claim | Confidence | Why |
| --- | --- | --- |
| Recalibration and ratio-scale fixes are right | High | Hand-calculated, compared against pricing from scratch, drift test |
| Per-wall height meets every listed behaviour | High | Each bullet is a test, including after reload |
| Legacy interpretation keeps numbers stable | High for the records I modelled, Moderate overall | I inferred old builds' file contents from code (`SHAPE_KEYS` already had `height_ft`); I have no real old files |
| Preview contract (commit, cancel, undo, zero, set-of-one) | High | Exact-equality tests on tilted placements, plus a check against the immediate commands |
| Circular array frame fix | Moderate | Right for the "rotated base = same positions" invariant; the centre semantics are an assumption (above) |
| No other number-changing defects remain | Moderate | I read every module; areas I only skimmed are `units.js` parsing edge cases and the multiplier repair |

## AI and tools

I used Claude Code (an AI coding agent) for the whole of this work: reading both
codebases, writing reproduction probes, implementing the changes, writing the tests and
drafting this handoff. Everything above was then checked by running it.

* **Clear wins:**
  * Reading every module in both packages quickly.
  * Writing probes that reproduced each suspected bug *before* changing code. The probe
    output is the evidence quoted in Findings.
  * Running the new tests against the original code, to prove they fail there.
* **Proposals I rejected or changed:**
  * **Holding a transaction open for the whole preview session.** The first preview
    version did this: start the transaction at session open, abort on cancel. It was
    elegant and gave an exact restore. The probe showed it made a second session on the
    same document throw, so I replaced it with restore-then-transact at commit.
  * **Storing the priced height in `computed`.** I considered it and rejected it (see
    Regressions considered).
  * **Patching the recalibration fast path** (squaring for areas, special-casing legs).
    I rejected that in favour of deleting it. It was another cache that would drift
    again.
* **Independent review.** After I'd finished, I ran two fresh review agents, one per
  assessment. They were given only the brief and the code, not my conclusions, so their
  read wasn't anchored on mine. They found the seven issues listed under "Found in a
  second, independent review pass", each with a reproduction script. I re-ran each
  script before and after fixing. One claim was wrong (the legacy `"0"` case), and I
  rejected it after checking the old pricing expression.
* **Verified independently:** the hand calculations listed under Verification, and the
  before/after probe runs.

## Anything else

* `fixtures/demo-project.json` is a pre-feature file. It's a good regression asset, so I
  deliberately didn't regenerate it.
* In the takeoff engine, re-pricing is cheap and caches go stale, so re-pricing from
  geometry is the safe default whenever in doubt.
* In CAD, take the brief's warning literally: test anything frame-related on a rotated,
  offset placement. Identity placements hide frame errors.
