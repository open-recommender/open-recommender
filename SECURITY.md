# Security policy

## Report privately

Use [GitHub private vulnerability reporting](https://github.com/open-recommender/open-recommender/security/advisories/new). Please keep sensitive details out of public issues, discussions and pull requests.

Include the commit or release, runtime, database, affected component, expected behavior, observed impact and a minimal example with synthetic data. Remove keys, database URLs, raw histories and personal information. Only use isolated systems you own or have permission to test. Coordinate disclosure with maintainers in the private report.

## Supported code

During v1.0 preparation, report against the latest main commit. There is no promised support window for earlier previews. This policy covers the self-hosted server, embedded packages, SDK, CLI and official build process in this repository.

Maintainers should confirm scope privately, reproduce with synthetic inputs, prepare a regression check and fix, then agree on disclosure timing. If a credential was exposed, revoke and replace it immediately. Removing it from source alone is insufficient.

## Running a server

Keep API and admin keys on trusted servers. Generate distinct random values for each installation. The API key grants project-wide access to submit events and request recommendations for any user. Your backend must authorize the user before choosing the user ID. Restrict the admin key to operators. Rotate keys in the deployment configuration and restart the service.

Use HTTPS at the edge, restrict admin routes, rate-limit requests and alert on repeated authentication failures. Keep database files, connection strings and backups private. See the [operations guide](https://open-recommender.github.io/open-recommender/operations/) and [trust boundaries](security/threat-model.md).

## Dependency review

Review available updates weekly. For confirmed affected dependencies, target mitigation within 24 hours for active exploitation or critical impact, 7 days for high impact, 30 days for medium and 90 days for low. If a fix is unavailable, document the mitigation, owner and next review date privately. These are maintenance targets, not guaranteed response times.

[Self-assessment](security/asvs.md) · [Independent review brief](security/review.md)
