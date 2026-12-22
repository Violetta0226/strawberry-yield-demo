"""F3 protocol safety. Uses no production images or existing jobs."""
import hashlib
import io
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

from demo.pc_inspection import checked_revision
from demo import pc_playback as playback


class F3Playback(unittest.TestCase):
    def setUp(self):
        self.identity = dict(job="branch", video=hashlib.sha256(b"clip").hexdigest(), rev=3)
        self.book = SimpleNamespace(identity=lambda: dict(self.identity), result={"key": "sheet"})

    def test_original_file_is_checked_and_discarded(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with playback.original(self.book, root, io.BytesIO(b"clip"), 4) as clip:
                self.assertEqual(clip.read_bytes(), b"clip")
            for data in (b"oops", b"abc"):
                with self.assertRaises(ValueError), playback.original(self.book, root, io.BytesIO(data), 4):
                    self.fail("wrong source accepted")
            self.assertEqual(list(root.iterdir()), [])

    def test_wrong_snapshot_never_used_for_lookup(self):
        for changes in (dict(job="other"), dict(video="other"), dict(rev=4), dict(rev=2),
                        dict(rev=False), dict(extra=True)):
            token = dict(self.identity, **changes)
            with self.assertRaises(playback.SnapshotConflict):
                playback.find(self.book, dict(identity=token, number=1))
        with self.assertRaises(playback.SnapshotConflict):
            playback.verify_identity(self.book, dict(self.identity, rev=4), retry=True)
        playback.verify_identity(self.book, dict(self.identity, rev=2), retry=True)

    def test_no_frame_id_or_temporary_number_as_official(self):
        for value in ("T1", "L0", "R01", True, 1.5, -1, None):
            with self.assertRaises(ValueError):
                playback.find(self.book, dict(identity=self.identity, number=value))
        self.book.find = lambda n: dict(entity=dict(uid=17, official=8), frames=[6], events=["R08"])
        record = playback.find(self.book, dict(identity=self.identity, number=5))
        self.assertEqual((record["uid"], record["official"], record["frames"]), (17, 8, [6]))

    def test_legal_actions_and_preview_never_exports(self):
        def submit(op, request, **token):
            self.assertEqual(token, dict(self.identity, preview=True))
            return dict(rev=4, n=2, g=None, classes=[1, 0, 1], D7=0.4)
        self.book.submit = submit
        payload = dict(key="sheet", identity=self.identity, rev=3, preview=True, request="request-1")
        for op in (dict(action="ignore", rid="R01", uid=2), dict(action="raise", rid="T04"),
                   dict(action="keep"), dict(action="class", uid=1, value=3)):
            with self.assertRaises(ValueError):
                playback.submit(self.book, None, dict(payload, op=op), checked_revision)
        result = playback.submit(self.book, None, dict(payload, op=dict(action="defer", rid="R01")), checked_revision)
        self.assertIsNone(result["sum_g"])
        self.assertEqual(result["classes"], [1, 0, 1])

    def test_only_included_identities_explain_the_ledger(self):
        # Fixture includes an unresolved grade and a pending entity without a number.
        rows = [dict(uid=10, official=1, cls=2, included=True, members=[1, 2]),
                dict(uid=12, official=4, cls=None, included=True, members=[5]),
                dict(uid=13, official=None, cls=1, included=False, members=[9])]
        home = dict(n=2, classes=[0, 0, 1], unknown=1)
        result = dict(home, entities=rows)
        self.assertIs(playback.checked_home(result, home), home)
        for change in (dict(n=63), dict(unknown=0), dict(classes=[0, 1, 1])):
            with self.assertRaises(playback.SnapshotConflict):
                playback.checked_home(result, dict(home, **change))
        for change in (dict(official=None), dict(uid=10), dict(official=1)):
            with self.assertRaises(playback.SnapshotConflict):
                playback.checked_home(dict(result, entities=[rows[0], dict(rows[1], **change)]), home)
