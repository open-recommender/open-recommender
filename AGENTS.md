# OpenRecommender

Write simple, explicit code with clear names and direct control flow.
Follow each library’s official guidance for the version in use.

## Prevent regressions in this order

1. Fix the root cause. Design types, APIs, and data flow to make the mistake impossible where practical.
2. Enforce remaining rules with lint when they can be checked statically.
3. Cover remaining behavior with focused regression tests.

## Verification

- Run lint and affected tests. Report skipped or failing checks.
- Never weaken lint rules, tests, or formal specifications to make checks pass.
- Before release, formally verify that rankings contain unique, eligible items and respect the requested limit.
