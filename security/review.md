# Independent review brief

**Draft only.** Request full sponsorship. The project has a zero budget for fees, matching funds, deposits, subscriptions and follow-up work. Do not schedule a paid engagement. A possible route is [OSTIF](https://ostif.org/get-an-audit/). Funding and acceptance are unconfirmed.

[OpenRecommender](https://github.com/open-recommender/open-recommender) is an Apache-2.0 next-item recommender for developers. It processes pseudonymous behavioral histories. The self-hosted HTTP API and embedded Rust, Wasm and Python packages share a PCTM engine. No adoption or customer count is claimed.

## Proposed scope

1. Review service and admin authorization, project scoping, event retention, deletion and retry accounting in api/ and server.ts.
2. Review training publication, cached row integrity, snapshot decoding and resource limits across engine/, runtime/ and python/.
3. Review credential handling in sdk/ and scripts/, dependency trust, Docker and artifact provenance in the release workflows.

Start with the [threat model](threat-model.md), [ASVS worksheet](asvs.md), [proof limits](../proofs/README.md) and [operations guide](https://open-recommender.github.io/open-recommender/operations/). Use a clean checkout, the local Docker quickstart and synthetic records. No authorization is given to access live infrastructure, customers, registries or third-party services.

Before submission, record the exact commit, maintainers’ private contact, availability and written confirmation of full funding. Agree on scope, confidential reporting, fix verification and publication after remediation. Request a report with affected versions, evidence, severity, remediation priorities, residual limitations and retest results. No third-party review or certification has been obtained.

## Evidence to refresh before requesting support

- Attach the exact [CI runs](https://github.com/open-recommender/open-recommender/actions) and the matching release checksums. Keep customer data and credentials out of reports.
- OpenSSF Scorecard 5.7.0 on a clean source archive gave 10/10 each for Security-Policy, Dependency-Update-Tool, Dangerous-Workflow and Token-Permissions. Pinned-Dependencies scored 6/10. These are selected local checks only.
- Review the four npm warnings rather than suppressing them. The Dockerfile checks the pnpm archive against SHA-256 before offline installation. The Docker test, embedded packaging and release preparation scripts install locally packed archives offline with install scripts disabled. Those tests trust the build workspace.
- Trivy checks the final image filesystem against the advisory database available at run time. A clean result does not establish OS support, absence of unknown issues or security of excluded build stages.
