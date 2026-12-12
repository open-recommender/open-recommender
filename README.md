# OpenRecommender

A lightweight, open-source recommendation engine for apps with a watch history.

The goal is to let developers record what someone watches and request a ranked list of what to watch next. A viewer's latest activity should influence the next request, even between model updates.

## Project status

OpenRecommender is in the design stage. There is no installable release or hosted API yet.

## Design goals

- Start with watch history and content IDs. No ratings or content metadata required.
- Keep the engine small enough to self-host without a GPU.
- Verify core ranking rules, including result limits and duplicate removal, before release.

## License

[Apache License 2.0](LICENSE)
