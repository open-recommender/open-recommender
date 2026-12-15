"""Check the native extension using the same five profiles as Rust and Node."""

import json
import struct
import tempfile
import unittest
from pathlib import Path

from open_recommender import Recommender

ROOT = Path(__file__).resolve().parents[2]


class ModelTests(unittest.TestCase):
    def test_snapshot_file(self):
        model = Recommender.fit([["A", "B"], ["A", "C"]])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "model.pctm"
            model.save(path)
            self.assertEqual(model.serialize(), path.read_bytes())
            self.assertEqual(Recommender.load(path).serialize(), model.serialize())
            with self.assertRaises(FileExistsError):
                model.save(path)

    def test_profiles(self):
        fixture = json.loads((ROOT / "benchmarks/pctm-fixture.json").read_text())
        history = fixture["histories"][0]
        for profile, ids in fixture["expected"].items():
            with self.subTest(profile=profile):
                model = Recommender.fit(fixture["histories"], profile=profile)
                snapshot = model.serialize()
                restored = Recommender.deserialize(snapshot)
                self.assertEqual(restored.serialize(), snapshot)
                for candidate in (model, restored):
                    self.assertEqual(candidate.recommend(history), ids)
                    pairs = candidate.recommend_with_scores(history)
                    self.assertEqual([item for item, _ in pairs], ids)
                    self.assertEqual(
                        [struct.pack("<f", score) for _, score in pairs],
                        [struct.pack("<f", score) for score in fixture["scores"][profile]],
                    )

    def test_invalid_inputs_and_filtering(self):
        model = Recommender.fit([["A", "B"], ["A", "C"]])
        self.assertEqual(model.recommend(["A"], excluded=["C"]), ["B"])
        self.assertEqual(model.recommend(["A", "B", "C"]), [])
        with self.assertRaises(ValueError):
            model.recommend(["A"], limit=51)
        with self.assertRaises(ValueError):
            Recommender.fit([["A"]], profile="unknown")
        with self.assertRaises(ValueError):
            Recommender.deserialize(model.serialize()[:-1])
        with self.assertRaises(ValueError):
            Recommender.fit([[""]])
