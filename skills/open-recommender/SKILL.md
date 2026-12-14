---
name: open-recommender
description: Integrate OpenRecommender into an app, record ordered purchases, reads or plays, train PCTM and verify next-item recommendations. Use for OpenRecommender HTTP, SDK or embedded integrations.
---

Inspect the app's backend, catalog IDs and existing interaction history. Pick one action to predict. Keep purchases, clicks and plays in separate histories.

- If the app already owns ordered histories, consider the [embedded engine](https://open-recommender.github.io/open-recommender/embedded/) or [Python](https://open-recommender.github.io/open-recommender/python/). Fit once per refresh and reuse the model.
- For managed history in a self-hosted server, use the [HTTP contract](https://open-recommender.github.io/open-recommender/openapi.yaml) or [backend SDK](https://open-recommender.github.io/open-recommender/sdk/). Follow the source install instructions. Registry releases may lag the checkout.

For an isolated demo, run `bash scripts/quickstart.sh` from the [source checkout](https://github.com/open-recommender/open-recommender). Verify that u7 sees film-B then film-C before training and film-C then film-B after. Never seed an existing project with demo data.

For an HTTP integration:

1. Derive a pseudonymous user ID from the authenticated session. Keep API_KEY in the backend and ADMIN_KEY in the administrative job. Send stable eventId, userId, itemId and the original ISO 8601 occurredAt to POST /v1/events. Reuse the identical event on retries.
2. [Train](https://open-recommender.github.io/open-recommender/training/) only in the intended environment. Check modelVersion after POST /admin/train. New events update recent history immediately. Updated transition scores require a successful fit.
3. Call POST /v1/recommendations from the backend. Reuse an Idempotency-Key only for retries of the same request. Resolve IDs in order against the live catalog, remove inaccessible items and hide an empty row.
4. Test a new user, an existing user, a retried event, and an unavailable item. Verify the app's rendered order, not just a successful HTTP response. Report the setup, evidence and any untested paths.
