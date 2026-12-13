# /// script
# requires-python = ">=3.10,<3.11"
# dependencies = ["numpy==1.26.4","pandas==2.3.3","scipy==1.12.0","rectools==0.13.0"]
# ///
"""Regression checks for the temporal experiment. No data download required."""

import unittest

import numpy as np
import pandas as pd
from holdout import (
    DAY,
    RETENTION,
    TEST,
    baselines,
    digest,
    exclude,
    matched_training,
    paired,
    requests,
    split,
)


def events(*records):
    return pd.DataFrame(records, columns=["user_id", "video_id", "time_ms"])


class ProtocolTests(unittest.TestCase):
    def test_first_answer_survives_even_when_excluded(self):
        watches = events(
            (1, 1, TEST - RETENTION),
            (1, 2, TEST),
            (2, 2, TEST - 1),
            (2, 9, TEST),
            (2, 3, TEST + 1),
            (3, 3, TEST - 1),
            (3, 3, TEST),
            (3, 2, TEST + 1),
            (4, 2, TEST - 1),
            (4, 3, TEST + 3 * DAY - 1),
            (5, 2, TEST + 3 * DAY),
        )
        train, first = split(watches, TEST)
        self.assertEqual(list(first.user_id), [1, 2, 3, 4])
        queries = requests(train, first, TEST)
        self.assertEqual([q.target for q in queries], [2, 9, 3, 3])
        self.assertEqual(
            [exclude(q, set(train.video_id)) for q in queries], ["cold", "unknown", "repeat", None]
        )

    def test_windows_ties_and_last_item_backfill(self):
        train = events(
            (1, 8, TEST - 7 * DAY),
            (1, 1, TEST - DAY),
            (2, 1, TEST - 9),
            (2, 2, TEST - 8),
            (3, 1, TEST - 7),
            (3, 2, TEST - 6),
            (4, 3, TEST - 5),
            (5, 4, TEST - 4),
            (6, 5, TEST - DAY),
            (7, 3, TEST - DAY),
            (8, 3, TEST - DAY),
            (9, 3, TEST - DAY),
        )
        q = requests(train, events((1, 3, TEST)), TEST)
        ranked = baselines(train, q, TEST)
        self.assertEqual(ranked["week"][0], [3, 2, *sorted([4, 5], key=digest)])
        self.assertEqual(ranked["day"][0], [2, *sorted([3, 4], key=digest)])
        self.assertEqual(ranked["last"][0], [2, 3, *sorted([4, 5], key=digest)])
        self.assertNotIn(8, requests(train, events((10, 8, TEST)), TEST)[0].popular)

    def test_age_comparison_keeps_each_viewers_latest_common_count(self):
        recent = events((1, 1, 1), (1, 2, 2), (2, 3, 2), (3, 9, 4))
        older = events((1, 4, 0), (2, 5, 0), (2, 6, 1), (4, 8, 0))
        left, right = matched_training(recent, older)
        self.assertEqual(left.video_id.tolist(), [2, 3])
        self.assertEqual(right.video_id.tolist(), [4, 6])

    def test_pairing_threshold_and_uncertainty(self):
        reference = np.linspace(0.1, 0.9, 20)
        above = paired(reference + 0.03, reference)
        self.assertTrue(above["passes"])
        np.testing.assert_allclose(above["difference95"], [0.03, 0.03])
        self.assertFalse(paired(reference + 0.02, reference)["passes"])
        self.assertFalse(paired(reference, np.zeros(20))["passes"])
        uncertain = paired(np.array([1.0, 0.1]), np.full(2, 0.5))
        self.assertGreater(uncertain["relativeGain"], 0.05)
        self.assertFalse(uncertain["passes"])


if __name__ == "__main__":
    unittest.main()
