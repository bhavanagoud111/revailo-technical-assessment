# SPDX-License-Identifier: LGPL-2.1-or-later
# ***************************************************************************
# *   Copyright (c) 2026 FreeCAD Developers                                  *
# *   This program is free software under the LGPL; see LICENCE.             *
# ***************************************************************************
"""Previewable placement.

Move, Rotate and Scale each apply their transformation the moment they are
called. The interactive tools want to SHOW a transformation first and only
write it into the document when the user accepts it, and they want to do that
for a whole selection at once rather than one object at a time.

A `PreviewSession` holds ONE transformation over a set of objects. While the
session is open the document shows the transformed state; `commit` makes it
permanent as a single undoable step and `cancel` puts everything back.

How it is built
---------------
The session remembers, when it opens, every target's placement and every
proxy's pending change list (downstream objects included). It does NOT hold a
document transaction open for its whole life, so two sessions -- or a session
and any other command -- can coexist on one document.

* `set_transform` writes `transform * original` for every target, always from
  the placement it had when the session opened, and remembers exactly what it
  wrote. Setting a new transformation REPLACES the last one; dragging a handle
  back and forth cannot accumulate. The document is recomputed so downstream
  objects (an array whose base moved) show it too.
* `commit` puts the originals back and recomputes -- the document is now in
  its pre-session state -- then opens ONE transaction, writes the very
  placements that were shown (the same values, not recomputed ones), and
  recomputes. So what is committed is exactly what was shown, it is one undo
  step, and undoing it returns the pre-session placements and derived state.
* `cancel` writes the originals back, recomputes so every downstream object's
  derived state describes them again, and takes back out of the targets'
  pending change lists what the preview put there, so nothing recorded during
  the preview is left for a later recompute to misread (edits made to other
  objects meanwhile are kept). Nothing reaches the undo stack.
* If the caller already has a transaction open when the session commits, the
  commit joins it rather than replacing it.

The selection is resolved exactly the way Move and Rotate resolve theirs: one
object is a set of one, groups are expanded into their contents, duplicates
are dropped, and a group's own placement is not transformed (its contents
are). The transformation is applied in GLOBAL coordinates, composed on the
left, which is what `move` and `rotate(..., comp=True)` do -- so a committed
preview is the same placement the immediate command would have produced.
"""

import FreeCAD as App

from draftutils import gui_utils
from draftutils import utils


def _is_group(obj):
    return obj.isDerivedFrom("App::DocumentObjectGroup")


class PreviewSession:
    """A transformation shown over a set of objects before it is committed."""

    def __init__(self, objects, label="Preview"):
        # one object behaves exactly like a set of one -- groups included
        selection = objects if isinstance(objects, list) else [objects]
        selection = [o for o in selection if o is not None]
        self.objects = utils.filter_objects(utils.get_group_contents(selection)) if selection else []

        if not self.objects:
            raise ValueError("A preview needs at least one object.")

        self.label = label
        self.document = self.objects[0].Document

        # what the transformation is applied to: everything that carries a
        # placement of its own, which a group's contents do and a group does not
        self._targets = [o for o in self.objects if not _is_group(o) and hasattr(o, "Placement")]

        self.transform = App.Placement()
        self._originals = {obj.Name: App.Placement(obj.Placement) for obj in self.objects}
        self._shown = {}  # name -> the exact placement on screen, when not the original
        self._tracking = self._record_change_tracking()
        self._active = True

    # -- state -------------------------------------------------------------
    @property
    def is_active(self):
        return self._active

    def original_placement(self, obj):
        """The placement `obj` had when the session opened."""
        return App.Placement(self._originals[obj.Name])

    def placements(self):
        """What the preview is currently showing, per object."""
        return {obj.Name: App.Placement(obj.Placement) for obj in self.objects}

    # -- driving the preview ----------------------------------------------
    def set_transform(self, placement):
        """Show `placement`, applied in global coordinates, over the set.

        Replaces whatever the session was showing: the result is always
        `placement * original`, never a composition with an earlier preview.
        """
        self._check_active()
        self.transform = App.Placement(placement)
        for obj in self._targets:
            shown = self.transform * self._originals[obj.Name]
            self._shown[obj.Name] = App.Placement(shown)
            obj.Placement = shown
        self.document.recompute()
        return self

    def move(self, vector):
        """Show a translation by `vector`. A zero vector is a translation too."""
        return self.set_transform(App.Placement(App.Vector(vector), App.Rotation()))

    def rotate(self, angle, center=App.Vector(0, 0, 0), axis=App.Vector(0, 0, 1)):
        """Show a rotation of `angle` degrees about `axis` through `center`.

        `center` and `axis` are global, as in `draftfunctions.rotate.rotate`.
        """
        return self.set_transform(
            App.Placement(App.Vector(0, 0, 0), App.Rotation(App.Vector(axis), angle),
                          App.Vector(center))
        )

    def reset(self):
        """Show the identity again (the session stays open)."""
        return self.set_transform(App.Placement())

    # -- ending the session ------------------------------------------------
    def commit(self):
        """Make what is being shown permanent, as one undoable step."""
        self._check_active()
        doc = self.document
        # back to the pre-session state, so the transaction's snapshot -- the
        # state `undo` returns to -- is the document before the session
        self._write_originals()
        doc.recompute()
        # A transaction the caller already has open is theirs: it is not ours
        # to replace or to close. The commit joins it (its snapshot already
        # predates the session) instead of silently discarding it.
        own_transaction = getattr(doc, "_open", None) is None
        if own_transaction:
            doc.openTransaction(self.label)
        for obj in self._targets:
            # the exact placement that was shown (identity if nothing was set)
            obj.Placement = App.Placement(self._shown.get(obj.Name, self._originals[obj.Name]))
        doc.recompute()
        if own_transaction:
            doc.commitTransaction()
        self._active = False
        gui_utils.select(self.objects)
        return self.objects

    def cancel(self):
        """Put the document back the way it was when the session opened."""
        if not self._active:
            return self.objects
        self._write_originals()
        # derived state (an array's elements, downstream of a moved base) is
        # only as good as the last recompute: re-derive it from the originals
        self.document.recompute()
        self._restore_change_tracking()
        self._active = False
        return self.objects

    def _write_originals(self):
        for obj in self._targets:
            if obj.Name in self._shown:
                obj.Placement = App.Placement(self._originals[obj.Name])

    def _check_active(self):
        if not self._active:
            raise RuntimeError("This preview session has already ended.")

    # -- change tracking ---------------------------------------------------
    def _record_change_tracking(self):
        """Each TARGET's pending change list when the session opened.

        Only targets: the preview writes nothing but their placements. Other
        objects' lists belong to whatever else is happening in the document
        and are left alone (restoring them wholesale erased edits made to
        unrelated objects during the session).
        """
        out = {}
        for obj in self._targets:
            proxy = getattr(obj, "Proxy", None)
            if proxy is None:
                continue
            pending = getattr(proxy, "props_changed", None)
            out[obj.Name] = (obj, proxy, None if pending is None else list(pending))
        return out

    def _restore_change_tracking(self):
        """Remove what the preview added to a target's change list, keep the
        rest. What the preview adds is "Placement" -- and cancel has just put
        the original placement back, so for this session it is no change at
        all. Anything else recorded since (a real edit made while the session
        was open) is kept, so a later recompute still rebuilds for it."""
        for obj, proxy, before in self._tracking.values():
            now = list(getattr(proxy, "props_changed", None) or [])
            base = list(before or [])
            since = now[len(base):] if now[:len(base)] == base else now
            # an object the cancel's recompute already settled has nothing
            # pending at all
            kept = (base + [p for p in since if p != "Placement"]) if obj.isTouched else []
            if kept:
                proxy.props_changed = kept
            elif hasattr(proxy, "props_changed"):
                delattr(proxy, "props_changed")


def begin_preview(objects, label="Preview"):
    """Open a preview session over `objects`."""
    return PreviewSession(objects, label=label)
