"""The parametric Draft Array."""

import math
import unittest

from tests import _path  # noqa: F401

import FreeCAD as App

from draftmake.make_wire import make_rectangle
from draftmake.make_array import (
    make_ortho_array, make_polar_array, make_circular_array,
)
from draftobjects.array import rect_placements, polar_placements


def positions(obj):
    return [(round(p.Base.x, 6), round(p.Base.y, 6), round(p.Base.z, 6))
            for p in obj.PlacementList]


class TestOrthoArray(unittest.TestCase):
    def setUp(self):
        self.doc = App.newDocument("test")
        App.ActiveDocument = self.doc
        self.rect = make_rectangle(10, 5, doc=self.doc)

    def test_count_is_the_product_of_the_three_numbers(self):
        a = make_ortho_array(self.rect, n_x=3, n_y=2, n_z=2, doc=self.doc)
        self.assertEqual(a.Count, 12)
        self.assertEqual(len(a.PlacementList), 12)

    def test_the_base_object_is_one_of_the_elements(self):
        a = make_ortho_array(self.rect, n_x=2, n_y=1, n_z=1, doc=self.doc)
        self.assertIn((0.0, 0.0, 0.0), positions(a))

    def test_elements_sit_on_the_interval_grid(self):
        a = make_ortho_array(self.rect, v_x=App.Vector(20, 0, 0),
                             v_y=App.Vector(0, 30, 0), n_x=2, n_y=2, n_z=1,
                             doc=self.doc)
        self.assertEqual(sorted(positions(a)),
                         sorted([(0, 0, 0), (0, 30, 0), (20, 0, 0), (20, 30, 0)]))

    def test_changing_a_parameter_reprices_the_array(self):
        a = make_ortho_array(self.rect, n_x=2, n_y=1, n_z=1, doc=self.doc)
        a.NumberX = 4
        self.doc.recompute()
        self.assertEqual(a.Count, 4)
        self.assertEqual(len(a.Shape.Children), 4)

    def test_the_shape_carries_one_copy_per_placement(self):
        a = make_ortho_array(self.rect, n_x=3, n_y=1, n_z=1, doc=self.doc)
        self.assertEqual(len(a.Shape.Children), a.Count)

    def test_moving_the_base_moves_every_element(self):
        a = make_ortho_array(self.rect, n_x=2, n_y=1, n_z=1, doc=self.doc)
        self.rect.Placement = App.Placement(App.Vector(0, 0, 9), App.Rotation())
        self.doc.recompute()
        for p in a.PlacementList:
            self.assertAlmostEqual(p.Base.z, 9)

    def test_rect_placements_is_pure(self):
        pls = rect_placements(App.Placement(), App.Vector(10, 0, 0),
                              App.Vector(0, 10, 0), App.Vector(0, 0, 10), 2, 2, 1)
        self.assertEqual(len(pls), 4)


class TestPolarArray(unittest.TestCase):
    def setUp(self):
        self.doc = App.newDocument("test")
        App.ActiveDocument = self.doc
        self.rect = make_rectangle(10, 5, doc=self.doc)
        self.rect.Placement = App.Placement(App.Vector(100, 0, 0), App.Rotation())
        self.doc.recompute()

    def test_a_full_circle_of_four_puts_one_element_every_ninety_degrees(self):
        a = make_polar_array(self.rect, number=4, angle=360, doc=self.doc)
        self.assertEqual(a.Count, 4)
        got = sorted((round(p.Base.x, 6), round(p.Base.y, 6)) for p in a.PlacementList)
        want = sorted([(100, 0), (0, 100), (-100, 0), (-0, -100)])
        for (gx, gy), (wx, wy) in zip(got, want):
            self.assertAlmostEqual(gx, wx, places=6)
            self.assertAlmostEqual(gy, wy, places=6)

    def test_every_element_keeps_its_distance_from_the_centre(self):
        a = make_polar_array(self.rect, number=7, angle=360, doc=self.doc)
        for p in a.PlacementList:
            self.assertAlmostEqual(p.Base.Length, 100, places=6)

    def test_a_partial_sweep_puts_the_last_element_on_the_far_end(self):
        a = make_polar_array(self.rect, number=3, angle=90, doc=self.doc)
        self.assertEqual(a.Count, 3)
        angles = sorted(round(math.degrees(p.Rotation.Angle), 6) for p in a.PlacementList)
        self.assertEqual(angles, [0.0, 45.0, 90.0])

    def test_the_elements_are_turned_as_well_as_moved(self):
        a = make_polar_array(self.rect, number=4, angle=360, doc=self.doc)
        turned = [round(math.degrees(p.Rotation.Angle), 6) for p in a.PlacementList]
        self.assertIn(90.0, turned)

    def test_an_interval_along_the_axis_lifts_each_successive_element(self):
        a = make_polar_array(self.rect, number=4, angle=360,
                             interval_axis=App.Vector(0, 0, 10), doc=self.doc)
        self.assertEqual(sorted(round(p.Base.z, 6) for p in a.PlacementList),
                         [0.0, 10.0, 20.0, 30.0])

    def test_a_centre_away_from_the_origin_is_respected(self):
        a = make_polar_array(self.rect, number=2, angle=360,
                             center=App.Vector(50, 0, 0), doc=self.doc)
        self.assertTrue(a.PlacementList[1].Base.isEqual(App.Vector(0, 0, 0), 1e-6))

    def test_polar_placements_is_pure(self):
        pls = polar_placements(App.Placement(App.Vector(10, 0, 0), App.Rotation()),
                               App.Vector(0, 0, 0), 360, 4,
                               App.Vector(0, 0, 1), App.Vector(0, 0, 0))
        self.assertEqual(len(pls), 4)


class TestCircularArray(unittest.TestCase):
    def setUp(self):
        self.doc = App.newDocument("test")
        App.ActiveDocument = self.doc
        self.rect = make_rectangle(10, 5, doc=self.doc)

    def test_the_base_is_the_first_element(self):
        a = make_circular_array(self.rect, r_distance=50, tan_distance=25,
                                number=2, doc=self.doc)
        self.assertTrue(a.PlacementList[0].Base.isEqual(App.Vector(), 1e-9))

    def test_each_ring_sits_at_its_radius(self):
        a = make_circular_array(self.rect, r_distance=50, tan_distance=100,
                                number=3, doc=self.doc)
        radii = sorted({round(p.Base.Length, 3) for p in a.PlacementList})
        self.assertEqual(radii, [0.0, 50.0, 100.0])

    def test_symmetry_rounds_the_ring_population_down(self):
        plain = make_circular_array(self.rect, r_distance=50, tan_distance=25,
                                    number=2, symmetry=1, doc=self.doc)
        four = make_circular_array(self.rect, r_distance=50, tan_distance=25,
                                   number=2, symmetry=4, doc=self.doc)
        self.assertEqual((four.Count - 1) % 4, 0)
        self.assertLessEqual(four.Count, plain.Count)

    def test_a_ring_too_tight_to_hold_a_copy_is_skipped(self):
        a = make_circular_array(self.rect, r_distance=50, tan_distance=100000,
                                number=3, doc=self.doc)
        self.assertEqual(a.Count, 1)


if __name__ == "__main__":
    unittest.main()


# ---------------------------------------------------------------------------
# Derived state must describe the shape the array actually shows -- zero
# elements included -- and must survive the inputs changing underneath it.
# ---------------------------------------------------------------------------
from draftobjects.array import circ_placements  # noqa: E402
from draftfunctions.move import move  # noqa: E402


def _doc():
    doc = App.newDocument("test")
    App.ActiveDocument = doc
    return doc


class TestDerivedZero(unittest.TestCase):
    def test_an_ortho_array_set_to_zero_shows_and_says_zero(self):
        doc = _doc()
        a = make_ortho_array(make_rectangle(10, 5, doc=doc), n_x=3, n_y=1, n_z=1, doc=doc)
        a.NumberX = 0
        doc.recompute()
        self.assertEqual(a.Count, 0)
        self.assertEqual(a.PlacementList, [])
        self.assertEqual(len(a.Shape.Children), 0)

    def test_a_polar_array_of_zero_has_no_elements(self):
        doc = _doc()
        a = make_polar_array(make_rectangle(10, 5, doc=doc), number=0, angle=360, doc=doc)
        self.assertEqual(a.Count, 0)
        self.assertEqual(len(a.Shape.Children), 0)

    def test_a_polar_array_of_one_is_the_base_alone_whatever_the_angle(self):
        doc = _doc()
        for angle in (360, 90):
            a = make_polar_array(make_rectangle(10, 5, doc=doc), number=1, angle=angle, doc=doc)
            self.assertEqual(a.Count, 1)
            self.assertTrue(a.PlacementList[0].isSame(App.Placement()))

    def test_a_circular_array_of_zero_circles_has_no_elements(self):
        doc = _doc()
        a = make_circular_array(make_rectangle(10, 5, doc=doc), number=0, doc=doc)
        self.assertEqual(a.Count, 0)

    def test_a_circular_array_with_no_tangential_room_is_the_base_alone(self):
        self.assertEqual(len(circ_placements(App.Placement(), 50, 0, App.Vector(0, 0, 1),
                                             App.Vector(), 3, 1)), 1)

    def test_an_array_that_loses_its_base_shows_nothing_and_says_so(self):
        doc = _doc()
        a = make_ortho_array(make_rectangle(10, 5, doc=doc), n_x=3, n_y=1, n_z=1, doc=doc)
        a.Base = None
        doc.recompute()
        self.assertEqual(a.Count, 0)
        self.assertEqual(len(a.Shape.Children), 0)

    def test_count_always_matches_the_shape(self):
        doc = _doc()
        a = make_ortho_array(make_rectangle(10, 5, doc=doc), n_x=2, n_y=2, n_z=1, doc=doc)
        for nx in (3, 0, 1, 0, 4):
            a.NumberX = nx
            doc.recompute()
            self.assertEqual(a.Count, len(a.PlacementList))
            self.assertEqual(a.Count, len(a.Shape.Children))
            self.assertEqual(a.Count, nx * 2)


class TestDerivedFollowsInputs(unittest.TestCase):
    def test_base_and_array_moved_in_one_recompute(self):
        doc = _doc()
        rect = make_rectangle(10, 5, doc=doc)
        a = make_ortho_array(rect, n_x=2, n_y=1, n_z=1, doc=doc)
        rect.Placement = App.Placement(App.Vector(0, 0, 7), App.Rotation())
        a.Placement = App.Placement(App.Vector(100, 0, 0), App.Rotation())
        doc.recompute()
        self.assertEqual([round(p.Base.z, 9) for p in a.PlacementList], [7.0, 7.0])

    def test_a_copied_array_does_not_share_its_change_list_with_the_original(self):
        doc = _doc()
        rect = make_rectangle(10, 5, doc=doc)
        a = make_ortho_array(rect, n_x=2, n_y=1, n_z=1, doc=doc)
        a.Placement = App.Placement(App.Vector(0, 0, 1), App.Rotation())  # pending, not recomputed
        c = move(a, App.Vector(0, 100, 0), copy=True)
        self.assertIsNot(getattr(c.Proxy, "props_changed", None), a.Proxy.props_changed)

    def test_a_reopened_array_carries_no_change_list_from_the_saving_session(self):
        doc = _doc()
        a = make_ortho_array(make_rectangle(10, 5, doc=doc), n_x=2, n_y=1, n_z=1, doc=doc)
        a.Placement = App.Placement(App.Vector(0, 0, 1), App.Rotation())  # pending at save time
        buf = doc.saveToBuffer()
        doc.restoreFromBuffer(buf)
        self.assertFalse(hasattr(a.Proxy, "props_changed"))


class TestCircularFrames(unittest.TestCase):
    """The ring rotation used to read `axis` in the base's OWN frame. On an
    identity base the two frames agree, which is the case the old tests
    tried; a rotated base is where they differ."""

    def positions(self, rot, center=App.Vector()):
        doc = _doc()
        rect = make_rectangle(10, 5, doc=doc)
        rect.Placement = App.Placement(App.Vector(3, 4, 0), rot)
        doc.recompute()
        a = make_circular_array(rect, r_distance=50, tan_distance=100, number=3,
                                center=center, doc=doc)
        return sorted((round(p.Base.x, 6), round(p.Base.y, 6), round(p.Base.z, 6))
                      for p in a.PlacementList)

    def test_a_rotated_base_puts_its_rings_where_an_unrotated_one_does(self):
        for rot in (App.Rotation(App.Vector(1, 0, 0), 90),
                    App.Rotation(App.Vector(1, 1, 0), 33),
                    App.Rotation(App.Vector(0, 0, 1), 45)):
            self.assertEqual(self.positions(rot), self.positions(App.Rotation()), rot)

    def test_rings_stay_in_the_plane_normal_to_the_axis(self):
        for p in self.positions(App.Rotation(App.Vector(1, 0, 0), 90)):
            self.assertAlmostEqual(p[2], 0.0, places=6)

    def test_each_ring_element_keeps_its_own_orientation_turned_about_the_axis(self):
        doc = _doc()
        rect = make_rectangle(10, 5, doc=doc)
        tilt = App.Rotation(App.Vector(1, 0, 0), 90)
        rect.Placement = App.Placement(App.Vector(), tilt)
        doc.recompute()
        a = make_circular_array(rect, r_distance=50, tan_distance=100, number=2, doc=doc)
        for p in a.PlacementList:
            # the element is the base turned about Z only: X axis of the tilt
            # stays horizontal
            self.assertAlmostEqual((p.Rotation * App.Vector(0, 0, 1)).z, 0.0, places=9)


class TestClosedEdge(unittest.TestCase):
    def test_an_open_wire_has_no_closing_edge(self):
        from draftmake.make_wire import make_wire
        from draftutils.utils import is_closed_edge
        doc = _doc()
        w = make_wire([App.Vector(0, 0, 0), App.Vector(1, 0, 0), App.Vector(1, 1, 0)], doc=doc)
        self.assertFalse(is_closed_edge(2, w))
        w.Closed = True
        self.assertTrue(is_closed_edge(2, w))


class TestFoundInReview(unittest.TestCase):
    def test_a_circular_array_turns_about_its_axis_reference(self):
        doc = _doc()
        rect = make_rectangle(10, 5, doc=doc)
        rect.Placement = App.Placement(App.Vector(100, 0, 0), App.Rotation())
        doc.recompute()
        ref = make_rectangle(1, 1, doc=doc)
        ref.Placement = App.Placement(App.Vector(100, 0, 0), App.Rotation())
        doc.recompute()
        plain = make_circular_array(rect, r_distance=50, tan_distance=100, number=2, doc=doc)
        withref = make_circular_array(rect, r_distance=50, tan_distance=100, number=2, doc=doc)
        withref.AxisReference = ref
        doc.recompute()
        key = lambda a: sorted((round(p.Base.x, 6), round(p.Base.y, 6)) for p in a.PlacementList)
        self.assertEqual(key(withref), key(plain))

    def test_a_full_turn_backwards_does_not_stack_the_last_element_on_the_first(self):
        pls = polar_placements(App.Placement(App.Vector(10, 0, 0), App.Rotation()),
                               App.Vector(), -360, 3, App.Vector(0, 0, 1), None)
        pts = {(round(p.Base.x, 6), round(p.Base.y, 6)) for p in pls}
        self.assertEqual(len(pts), 3)

    def test_a_circular_array_with_no_axis_is_the_base_alone(self):
        self.assertEqual(len(circ_placements(App.Placement(), 50, 25, App.Vector(0, 0, 0),
                                             App.Vector(), 3, 1)), 1)


class TestScaleGroup(unittest.TestCase):
    def test_scaling_a_group_scales_its_contents_not_its_own_placement(self):
        from draftfunctions.scale import scale
        doc = _doc()
        r = make_rectangle(2, 2, doc=doc)
        g = doc.addObject("App::DocumentObjectGroup", "Group")
        g.addObject(r)
        scale(g, App.Vector(2, 2, 2), App.Vector(1, 1, 1))
        self.assertTrue(g.Placement.isIdentity())
