"""Contract coverage for the PC adapter; the only model footage here is the SDK's own test video."""
import json
import unittest
from types import SimpleNamespace

from demo.adapters.pc_sdk import Canvas, RACK, frame_result, PCAdapter, load_sdk
from demo.contracts import ContractError, validate_context, validate_result, metadata
from demo.pc_inspection import checked_revision, keyframes, video_info, manual_estimate

try:
    import cv2
    import numpy as np
    sdk = load_sdk()
except (ImportError, OSError, AttributeError):
    sdk = None


class PCInputs(unittest.TestCase):
    def test_context_opt_in(self):
        c = dict(source_name="sample", source_kind="image", width=1280, height=720, frame_index=0)
        self.assertNotIn("pc_fit", validate_context(c, 1280, 720))
        self.assertIs(validate_context(dict(c, pc_fit=True), 1280, 720)["pc_fit"], True)
        with self.assertRaises(ContractError):
            validate_context(dict(c, pc_fit="false"), 1280, 720)

    def test_non_native_needs_consent(self):
        adapter = object.__new__(PCAdapter)
        with self.assertRaisesRegex(ValueError, "1920"):
            adapter.predict(b"", dict(width=1280, height=720))

    def test_revision_fields(self):
        valid = {"rev": 1, "key": "test", "op": {"action": "restore", "uid": 2}}
        self.assertEqual(checked_revision(valid)["op"]["uid"], 2)
        for bad in [dict(valid, rev=True), dict(valid, op={"action":"delete"}),
                    dict(valid, op={"action":"restore","uid":None}), dict(valid, op={"action":"merge","uid":1})]:
            with self.assertRaises(ValueError):
                checked_revision(bad)
        ruler = dict(action="ruler",uid=1,frame=8,mm=40,points=[[20,5],[30,5]])
        self.assertEqual(checked_revision(dict(valid,op=ruler))["op"],ruler)
        for bad in [dict(ruler,points=[[False,2],[0,3]]),dict(ruler,mm=-1),dict(ruler,points=[])]:
            with self.assertRaises(ValueError):
                checked_revision(dict(valid,op=bad))

    def test_keyframes(self):
        self.assertEqual(keyframes(1,[]),[0])
        frames = keyframes(1499,[{"best":i} for i in range(80)])
        self.assertEqual(frames,sorted(set(frames)))
        self.assertEqual((frames[0],frames[-1],len(frames)),(0,1498,16))


@unittest.skipUnless(sdk, "PC SDK environment required")
class PCMapping(unittest.TestCase):
    def test_sdk_clip_metadata(self):
        self.assertEqual(video_info(RACK), 60)

    def test_manual_measurement_requires_correct_axes_and_domain(self):
        for w, l, complete in [(32,45,False),(45,32,True),(False,45,True)]:
            with self.assertRaises(ValueError):
                manual_estimate(sdk, dict(short_mm=w,long_mm=l,complete=complete))
        data = manual_estimate(sdk, dict(short_mm=32,long_mm=45,complete=True))
        self.assertEqual(data, sdk.estimate(32,45,source="manual",complete=True,immature=False))
        outside = manual_estimate(sdk, dict(short_mm=32,long_mm=99,complete=True))
        self.assertTrue(outside["reject"])
        self.assertIsNone(outside["estimated_g"])

    def test_weight_and_class_contract(self):
        adapter = PCAdapter({"device":"cpu"})
        self.assertFalse(adapter.metadata["ready"])
        self.assertEqual(adapter.metadata["version"], "2026.12.21")
        self.assertEqual(adapter.sdk.__name__, "strawberry_sdk")
        self.assertTrue(hasattr(adapter.sdk, "Playback"))
        self.assertEqual(adapter.metadata["model_sha256"],sdk.release()["sha256"])
        self.assertEqual(adapter.metadata["maturity_classes"],["immature","semi_ripe","ripe"])
        self.assertIsNone(adapter.session.net)

    def test_coordinates_and_padding(self):
        portrait = Canvas(540,1080)
        self.assertEqual(portrait.xy(690,0),[0,0])
        self.assertEqual(portrait.xy(1230,1080),[540,1080])
        self.assertIsNone(portrait.mask(dict(roi=[0,0,10,20],mask=np.ones((20,10),bool))))
        roi,mask=portrait.mask(dict(roi=[688,1,700,21],mask=np.ones((20,12),bool)))
        self.assertEqual(roi,[0,1,10,21])
        self.assertEqual(mask.sum(),200)
        self.assertEqual(Canvas(1280,720).xy(960,540),[640.,360.])

    def test_strong_counts_masks_and_code_are_independent(self):
        mask = np.ones((10,10),bool)
        mask[2:6,2:6] = False
        marker = dict(id=4,x=10,y=10,x0=1,x1=20,x2=20,x3=1,y0=1,y1=1,y2=20,y3=20)
        module = SimpleNamespace(markers=lambda _: [marker], geometry=sdk.geometry, unpack_instance=sdk.unpack_instance)
        records = [dict(id=str(i),box=[10,10,20,20],roi=[10,10,20,20],conf=conf,mask=mask,**{"class":i%3})
                   for i,conf in enumerate([.25,.6,.9,.249])]
        packet = dict(instances=[sdk.primitives.pack_instance(obj) for obj in records],strong_counts=[1,1,1])
        output = frame_result(module,packet,None,Canvas(1920,1080))
        info = metadata(dict(name="test",capabilities=dict.fromkeys(["detection","segmentation","maturity","markers","pixel_size"],True)))
        data=validate_result(output,info,dict(width=1920,height=1080))
        self.assertEqual(len(data["objects"]),3)
        self.assertEqual(len(data["markers"]),1)
        self.assertEqual(data["markers"][0]["status"],"decoded_unverified")
        self.assertEqual(data["objects"][0]["measurements"][0]["value"],84)
        self.assertEqual([o["maturity"]["label"] for o in data["objects"]],["immature","semi_ripe","ripe"])
        self.assertNotIn("NaN",json.dumps(data,allow_nan=False))
        packet["strong_counts"]=[2,1,1]
        with self.assertRaises(ValueError):
            frame_result(module,packet,None,Canvas(1920,1080))


if __name__ == "__main__":
    unittest.main()
