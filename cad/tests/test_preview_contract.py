"""The preview session's contract, one test per sentence of it.

* A session holds one transformation, not a history of them.
* What is committed is exactly what was shown.
* Cancel restores the document exactly, downstream objects included, and
  leaves nothing behind for a later recompute to trip over.
* A committed session is one undoable step back to the pre-session state; a
  cancelled one leaves nothing on the undo stack.
* A zero transformation is a transformation.
* One object behaves exactly like a set of one, groups included.

Placements are deliberately NOT the identity: a rotated, offset object is
where a frame mistake shows, and the identity is where it hides.
"""

import unittest

from tests import _path  # noqa: F401

import FreeCAD as App

from draftfunctions.move import move
from draftfunctions.preview import begin_preview
from draftfunctions.rotate import rotate
from draftmake.make_array import make_ortho_array, make_polar_array
from draftmake.make_wire import make_rectangle


def exact(p):
    """A placement as plain numbers, for EXACT comparison (no tolerance)."""
    return (tuple(p.Base), tuple(p.Rotation.Q))


def derived(arr):
    """Everything an array derives, as plain numbers."""
    return (arr.Count, [exact(p) for p in arr.PlacementList],
            [tuple(v) for v in arr.Shape.Points])


TILTED = App.Placement(App.Vector(7, -3, 2), App.Rotation(App.Vector(1, 1, 0), 33))


class Scene:
    """A rotated base, an array of it, and a second loose object."""

    def __init__(self):
        self.doc = App.newDocument("preview")
        App.ActiveDocument = self.doc
        self.base = make_rectangle(10, 5, doc=self.doc)
        self.base.Placement = App.Placement(TILTED)
        self.other = make_rectangle(4, 4, doc=self.doc)
        self.other.Placement = App.Placement(App.Vector(0, 50, 0), App.Rotation(App.Vector(0, 0, 1), 20))
        self.doc.recompute()
        self.arr = make_ortho_array(self.base, v_x=App.Vector(20, 0, 0), n_x=3, n_y=1, n_z=1,
                                    doc=self.doc)
        self.doc.recompute()

    def state(self):
        return ({o.Name: exact(o.Placement) for o in self.doc.Objects}, derived(self.arr))


class TestOneTransformation(unittest.TestCase):
    def setUp(self):
        self.s = Scene()

    def test_setting_a_new_transform_replaces_the_last(self):
        p = begin_preview([self.s.base])
        p.move(App.Vector(10, 0, 0))
        p.move(App.Vector(10, 0, 0))
        want = App.Placement(App.Vector(10, 0, 0), App.Rotation()) * TILTED
        self.assertEqual(exact(self.s.base.Placement), exact(want))

    def test_dragging_back_and_forth_does_not_accumulate(self):
        p = begin_preview([self.s.base, self.s.other])
        before = self.s.state()
        for x in (5, -3, 12.5, 0.1, -7):
            p.move(App.Vector(x, x / 2, 0))
            p.rotate(x * 3, App.Vector(1, 2, 3), App.Vector(0, 1, 1))
        p.move(App.Vector(0, 0, 0))
        self.assertEqual(self.s.state(), before)

    def test_a_rotation_preview_replaces_a_move_preview(self):
        p = begin_preview([self.s.base])
        p.move(App.Vector(100, 0, 0))
        p.rotate(90, App.Vector(0, 0, 0), App.Vector(0, 0, 1))
        want = App.Placement(App.Vector(), App.Rotation(App.Vector(0, 0, 1), 90), App.Vector()) * TILTED
        self.assertEqual(exact(self.s.base.Placement), exact(want))


class TestCommit(unittest.TestCase):
    def setUp(self):
        self.s = Scene()

    def test_what_is_committed_is_exactly_what_was_shown(self):
        p = begin_preview([self.s.base, self.s.other])
        p.rotate(37, App.Vector(3, 4, 5), App.Vector(1, 0, 1))
        shown = self.s.state()
        p.commit()
        self.assertEqual(self.s.state(), shown)

    def test_a_committed_move_equals_the_immediate_move_command(self):
        p = begin_preview([self.s.base, self.s.other])
        p.move(App.Vector(1.1, 2.2, 3.3))
        p.commit()
        ref = Scene()
        move([ref.base, ref.other], App.Vector(1.1, 2.2, 3.3))
        ref.doc.recompute()
        self.assertEqual(self.s.state(), ref.state())

    def test_a_committed_rotation_equals_the_immediate_rotate_command(self):
        p = begin_preview([self.s.base, self.s.other])
        p.rotate(37, App.Vector(3, 4, 5), App.Vector(1, 0, 1))
        p.commit()
        ref = Scene()
        rotate([ref.base, ref.other], 37, App.Vector(3, 4, 5), App.Vector(1, 0, 1))
        ref.doc.recompute()
        self.assertEqual(self.s.state(), ref.state())

    def test_a_commit_is_one_undo_step_back_to_before_the_session(self):
        before = self.s.state()
        depth = len(self.s.doc.UndoNames)
        p = begin_preview([self.s.base, self.s.other], label="Drag")
        p.move(App.Vector(5, 0, 0))
        p.move(App.Vector(9, 1, 0))
        p.commit()
        self.assertEqual(self.s.doc.UndoNames[depth:], ["Drag"])
        self.s.doc.undo()
        self.assertEqual(self.s.state(), before)

    def test_redo_after_undo_brings_the_commit_back(self):
        p = begin_preview([self.s.base])
        p.move(App.Vector(0, 0, 4))
        p.commit()
        after = self.s.state()
        self.s.doc.undo()
        self.s.doc.redo()
        self.assertEqual(self.s.state(), after)

    def test_the_array_downstream_of_a_moved_base_is_right_after_commit(self):
        p = begin_preview([self.s.base])
        p.move(App.Vector(0, 0, 9))
        p.commit()
        self.assertEqual(self.s.arr.Count, 3)
        for pla in self.s.arr.PlacementList:
            self.assertAlmostEqual(pla.Base.z, TILTED.Base.z + 9)

    def test_moving_an_array_together_with_its_base(self):
        p = begin_preview([self.s.base, self.s.arr])
        p.move(App.Vector(0, 0, 9))
        p.commit()
        # every element follows the moved base ...
        for pla in self.s.arr.PlacementList:
            self.assertAlmostEqual(pla.Base.z, TILTED.Base.z + 9)
        # ... and a later recompute agrees with what is shown
        shown = derived(self.s.arr)
        self.s.arr.touch()
        self.s.doc.recompute()
        self.assertEqual(derived(self.s.arr), shown)


class TestCancel(unittest.TestCase):
    def setUp(self):
        self.s = Scene()

    def test_cancel_restores_placements_and_derived_state_exactly(self):
        before = self.s.state()
        p = begin_preview([self.s.base, self.s.arr, self.s.other])
        p.rotate(71, App.Vector(1, 1, 1), App.Vector(0, 1, 0))
        self.assertNotEqual(self.s.state(), before)
        p.cancel()
        self.assertEqual(self.s.state(), before)

    def test_cancel_leaves_nothing_on_the_undo_stack(self):
        depth = list(self.s.doc.UndoNames)
        p = begin_preview([self.s.base])
        p.move(App.Vector(1, 0, 0))
        p.cancel()
        self.assertEqual(self.s.doc.UndoNames, depth)

    def test_cancel_leaves_nothing_for_a_later_recompute_to_trip_over(self):
        p = begin_preview([self.s.base, self.s.arr])
        p.move(App.Vector(0, 0, 5))
        p.cancel()
        for o in self.s.doc.Objects:
            self.assertFalse(getattr(o.Proxy, "props_changed", None),
                             f"{o.Name} still carries a change list from the preview")
        # the next real edit is fully honoured
        self.s.base.Placement = App.Placement(App.Vector(0, 0, 40), App.Rotation())
        self.s.doc.recompute()
        for pla in self.s.arr.PlacementList:
            self.assertAlmostEqual(pla.Base.z, 40)

    def test_cancel_with_recomputes_frozen_still_leaves_no_stale_change_list(self):
        self.s.doc.RecomputesFrozen = True
        p = begin_preview([self.s.arr])
        p.move(App.Vector(1, 0, 0))
        p.cancel()
        self.s.doc.RecomputesFrozen = False
        self.assertFalse(getattr(self.s.arr.Proxy, "props_changed", None))
        self.s.base.Placement = App.Placement(App.Vector(0, 0, 40), App.Rotation())
        self.s.doc.recompute()
        for pla in self.s.arr.PlacementList:
            self.assertAlmostEqual(pla.Base.z, 40)


class TestZeroTransformation(unittest.TestCase):
    def setUp(self):
        self.s = Scene()

    def test_a_move_of_nothing_commits_as_one_step_and_changes_nothing(self):
        before = self.s.state()
        depth = len(self.s.doc.UndoNames)
        p = begin_preview([self.s.base, self.s.other])
        p.move(App.Vector(0, 0, 0))
        p.commit()
        self.assertEqual(self.s.state(), before)
        self.assertEqual(len(self.s.doc.UndoNames), depth + 1)
        self.s.doc.undo()
        self.assertEqual(self.s.state(), before)

    def test_a_rotation_of_zero_degrees_is_harmless(self):
        before = self.s.state()
        p = begin_preview([self.s.base, self.s.other])
        p.rotate(0, App.Vector(5, 5, 5), App.Vector(1, 0, 0))
        self.assertEqual(self.s.state(), before)
        p.commit()
        self.assertEqual(self.s.state(), before)

    def test_committing_without_setting_anything_is_the_identity(self):
        before = self.s.state()
        p = begin_preview([self.s.base])
        p.commit()
        self.assertEqual(self.s.state(), before)

    def test_a_zero_preview_can_be_cancelled(self):
        before = self.s.state()
        p = begin_preview([self.s.base])
        p.move(App.Vector())
        p.cancel()
        self.assertEqual(self.s.state(), before)


class TestSetOfOne(unittest.TestCase):
    def setUp(self):
        self.doc = App.newDocument("set")
        App.ActiveDocument = self.doc
        self.a = make_rectangle(10, 5, doc=self.doc)
        self.b = make_rectangle(4, 4, doc=self.doc)
        self.b.Placement = App.Placement(App.Vector(0, 50, 0), App.Rotation())
        self.group = self.doc.addObject("App::DocumentObjectGroup", "Group")
        self.group.addObject(self.a)
        self.group.addObject(self.b)
        self.doc.recompute()

    def test_one_object_and_a_list_of_it_select_the_same_set(self):
        self.assertEqual(begin_preview(self.a).objects, begin_preview([self.a]).objects)

    def test_one_group_and_a_list_of_it_select_the_same_set(self):
        one = begin_preview(self.group).objects
        self.assertEqual(one, begin_preview([self.group]).objects)
        self.assertIn(self.a, one)
        self.assertIn(self.b, one)

    def test_a_group_previews_and_commits_like_the_move_command(self):
        p = begin_preview(self.group)
        p.move(App.Vector(3, 0, 0))
        p.commit()
        self.assertTrue(self.a.Placement.Base.isEqual(App.Vector(3, 0, 0), 1e-12))
        self.assertTrue(self.b.Placement.Base.isEqual(App.Vector(3, 50, 0), 1e-12))
        # the group's own placement is not a thing Move touches
        self.assertTrue(self.group.Placement.isIdentity())

    def test_an_object_listed_twice_moves_once(self):
        p = begin_preview([self.a, self.a, self.group])
        p.move(App.Vector(1, 0, 0))
        p.commit()
        self.assertTrue(self.a.Placement.Base.isEqual(App.Vector(1, 0, 0), 1e-12))


class TestTwoSessions(unittest.TestCase):
    def test_sessions_on_different_objects_do_not_interfere(self):
        s = Scene()
        p = begin_preview(s.base)
        q = begin_preview(s.other)
        before_other = exact(s.other.Placement)
        p.move(App.Vector(1, 0, 0))
        q.move(App.Vector(0, 1, 0))
        q.cancel()
        p.commit()
        self.assertEqual(exact(s.other.Placement), before_other)
        want = App.Placement(App.Vector(1, 0, 0), App.Rotation()) * TILTED
        self.assertEqual(exact(s.base.Placement), exact(want))


class TestPolarArrayDownstream(unittest.TestCase):
    def test_a_polar_array_follows_a_previewed_base_and_comes_back_on_cancel(self):
        doc = App.newDocument("polar")
        App.ActiveDocument = doc
        base = make_rectangle(10, 5, doc=doc)
        base.Placement = App.Placement(App.Vector(100, 0, 0), App.Rotation())
        doc.recompute()
        arr = make_polar_array(base, number=4, angle=360, doc=doc)
        before = derived(arr)
        p = begin_preview(base)
        p.move(App.Vector(0, 0, 12))
        self.assertTrue(all(abs(pl.Base.z - 12) < 1e-9 for pl in arr.PlacementList))
        p.cancel()
        self.assertEqual(derived(arr), before)


if __name__ == "__main__":
    unittest.main()


class TestFoundInReview(unittest.TestCase):
    def test_cancel_keeps_an_unrelated_edit_made_while_recomputes_are_frozen(self):
        doc = App.newDocument("frozen")
        App.ActiveDocument = doc
        w = make_rectangle(10, 5, doc=doc)
        w2 = make_rectangle(1, 1, doc=doc)
        doc.RecomputesFrozen = True
        w2.Placement = App.Placement(App.Vector(1, 0, 0), App.Rotation())
        p = begin_preview(w)
        p.move(App.Vector(5, 0, 0))
        w2.Points = [App.Vector(0, 0, 0), App.Vector(100, 0, 0)]
        p.cancel()
        doc.RecomputesFrozen = False
        doc.recompute()
        self.assertAlmostEqual(w2.Length.Value, 100)  # rebuilt from the new points, not stale
        self.assertTrue(w.Placement.Base.isEqual(App.Vector(), 0))

    def test_commit_joins_a_transaction_the_caller_already_has_open(self):
        s = Scene()
        before = s.state()
        s.doc.openTransaction("Other")
        s.other.Placement = App.Placement(App.Vector(50, 0, 0), App.Rotation())
        s.doc.recompute()
        p = begin_preview(s.base)
        p.move(App.Vector(1, 0, 0))
        p.commit()
        s.doc.commitTransaction()
        self.assertEqual(s.doc.UndoNames, ["Other"])
        s.doc.undo()
        self.assertEqual(s.state(), before)
