---
title: How recommendations work
description: See what changes immediately after a watch, what training learns and how the server fills a recommendation list.
---

The [quickstart](../) starts with three videos. For the same viewer, the first two results change twice.

| Action                                         | First two results | Why                                             |
| ---------------------------------------------- | ----------------- | ----------------------------------------------- |
| Seed A, B, C                                   | A, B              | No watches yet. Use the starter order.          |
| Watch A                                        | B, C              | A is immediately excluded for this viewer.      |
| Another viewer watches A then C, and you train | C, B              | The model learned A → C. B fills the last slot. |

## What changes on each request

The server reads up to 20 of the viewer’s latest watches. It excludes **all** videos they watched in the last 28 days, including those outside the latest 20. It also excludes blocked items and duplicates.

Results come from three sources, in order. The response field `strategy` identifies the source of the first item.

1. **Personalized** uses the current model and recent watches. A fresh watch can change the order immediately if the model already knows related videos.
2. **Popular** fills free slots using watch counts from the last seven days. The server refreshes this list at startup, hourly and when training.
3. **Seed** fills any remaining slots in the order you chose. A new viewer with no history can still get popular and seeded videos.

If all candidates are excluded, you get `items: []` and `strategy: "empty"`. [Check your candidate lists](../troubleshooting/#empty-results).

## What training learns

The server groups the last 28 days of unblocked watches by viewer and puts them in time order. For each video, it looks at the next 20 plays. A video one position later contributes twice as much as a video two positions later. Direction matters. A → C does not imply C → A.

The model keeps up to 100 related videos per source. At request time, the Rust engine runs as WebAssembly and combines these relationships with the viewer’s recent history. SQLite holds the events and model on the same server.

## When to train

Start with a starter list. Once viewers have watched multiple videos, [compare the model with popularity](../data/) on several time periods. Enable personalization with [`POST /admin/train`](../api/#admin-operations) if the results justify it.

Training is separate from recording a watch. The hourly check refreshes a changed model after seven days, or earlier if no model is available. A model expires after 28 days. [Check model status](../operations/#check-the-running-project) to see which version is available.

The model cannot infer titles, languages, regional rights or subscription access from watch IDs. Check those constraints in your catalog before showing results.
