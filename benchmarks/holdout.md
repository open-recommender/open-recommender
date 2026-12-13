# KuaiRand-Pure temporal holdout

This protocol freezes the next evaluation after the [April holdout and weekly replay](README.md). Both earlier studies end before May 6. All dates are in 2022, UTC+8. The later period shares viewers and items with earlier periods. It tests future observations within one short-video feed.

## One prediction per viewer

- Use the same checksum, deduplication and long-view rules as `evaluate.read_watches`. Use each viewer’s first qualifying watch on May 3–5 for validation and May 6–8 for the final test. Stop at the end of the available log. Never advance to a second answer.
- Fit from the 28 days before the start of each period, excluding the cutoff and the exact lower boundary as in `pnpm compare`. Predict once at the cutoff with that fixed history. Report the full population and the existing 5,000-watch / 500-item and 50,000-watch / 3,000-item samples, seeds 42, 73 and 123. Use `evaluate.sample` to select whole histories within the selected catalog. Keep the original first targets.
- Choose one simple baseline per size by highest mean validation NDCG@10, equally weighting the three seeds. Break ties in order of seven-day popularity, one-day popularity, then last-video transition. Use positive watch counts within each popularity window, breaking ties by ascending SHA-256 of the item ID. Rank all immediate successors by count and the same tie rule, filling from seven-day popularity. Exclude previously watched videos. Refitting at the test cutoff must preserve the validation choice.
- Compare the server’s published ML-1M PCTM settings to that baseline. Use the entire fitted catalog. Require ordered IDs and float32 scores to match the authors’ Linux reference for every personalized top ten. Check native Rust and Wasm. New viewers use seven-day popularity. No starter list.
- For the primary comparison exclude, in order, viewers with no history, targets outside the fitted catalog and repeat targets. Report all exclusions, first requests including cold starts, how many receive personalization or popularity, empty results, out-of-catalog targets, history lengths and results for 1–5, 6–20 and 21+ watches. Report Hit@10, NDCG@10 and unique recommendations divided by training catalog size.
- Resample paired viewer differences in ascending viewer ID order with replacement using NumPy 1.26.4 `default_rng(422)`, 2,000 draws of the same size. Take the 2.5th and 97.5th percentiles of the difference in mean NDCG@10. Flag a row only with at least 5% relative improvement and a strictly positive lower bound. A zero baseline or an empty evaluation cannot pass. Smaller samples can overlap. Require all three seeds to pass before calling that size consistent. Review hits, coverage and empty responses separately. These intervals are descriptive and conditional on the validation choice.

## Equal-volume age comparison

On May 6, 7 and 8, compare two fits per midnight using only the first watch per viewer that day. Include all first targets and use the same up-to-28-day history as of midnight for both fits. For each training viewer take the smaller of their available watch counts in the fresh and six-day-old 28-day windows. Keep exactly that many latest watches from each window, preserving order. This matches training viewers and their individual event counts. Check the fit sizes before comparing. An unfitted target counts as a miss for personalized predictions.

Report per-day results and a paired comparison averaging each viewer’s contributions across their active days before resampling viewers. Each viewer has equal weight. Reuse the seed and percentile convention above. The catalog and the observations can still change, so this is a sensitivity check. It does not identify a causal effect or determine a production schedule.

Only aggregate results and hashes of ordered lists may leave the process. The source archive stays outside releases.
