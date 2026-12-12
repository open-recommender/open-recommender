---
name: design-md
description: Use when importing a user-selected Google Stitch screen or project into the repository's DESIGN.md. Requires Stitch MCP or a supplied export.
license: Apache-2.0
---

<!-- Adapted from google-labs-code/stitch-skills@953d8f86cb1d19517afc93350e376b56778ee73e for local DESIGN.md updates. -->

# Import a Stitch design

Read the root `DESIGN.md` first. Use the supplied export if available.
For a linked project, read only the requested screens through Stitch MCP.
If neither source is available, ask for an export or link.

## Retrieval and Networking

To analyze a Stitch project, retrieve screen metadata and design assets using Stitch MCP:

1. **Namespace & version discovery**: Run `list_tools` to find the Stitch MCP prefix (e.g., `mcp_stitch:`) and check whether the server exposes **V2** tools (`project_list`, `project_get`, `canvas_list`, `file_get`) or **V1** tools (`list_projects`, `get_project`, `list_screens`, `get_screen`, `download_file`).

2. **Project lookup** (if Project ID is not provided):
   - Call `[prefix]:project_list` (V1: `list_projects`) with `filter: "view=owned"`
   - Identify the target project by title or URL pattern
   - Extract the Project ID from the `name` field (e.g., `projects/13534454087919359824`)

3. **Screen & asset retrieval**:
   - **V2 (`/mcp/v2`):**
     - Call `[prefix]:canvas_list` (`{"projectId": "<projectId>"}`) to list all canvas nodes (`SCREEN`, `DESIGN_SYSTEM`, `HTML`, `IMAGE`) with their `sourceUri`, `title`, `width`, `height`, and `deviceType`. If `canvas_list` rejects a legacy (non-`DESIGN_V2`) project, tell the user to open `https://stitch.withgoogle.com/projects/<projectId>` to upgrade it to Canvas.
     - Call `[prefix]:file_get` (`{"projectId": "<projectId>", "paths": ["<node1.sourceUri>", ...]}`) to batch-fetch raw HTML (`content`), existing `DESIGN.md`, and any image assets (`data`).
     - Parse the HTML to extract Tailwind classes, custom CSS, and component patterns.
   - **V1 (`/mcp/v1`):**
     - Call `[prefix]:list_screens` with the numeric `projectId`, then `[prefix]:get_screen` with `{"name": "projects/{projectId}/screens/{screenId}"}` (do **not** pass separate `projectId` and `screenId` parameters) to retrieve `htmlCode.name` and `screenshot.name` (when present).
     - Call `[prefix]:download_file` with `name` set to `htmlCode.name` (raw HTML in `html`) and optionally `screenshot.name` (base64 PNG in `image`).
   - Do **not** fetch `downloadUrl` directly with `web_fetch`, `read_url_content`, or `curl` (those URLs require credentials and return a JSON wrapper rather than raw HTML/PNG).

4. **Project metadata extraction**:
   - Call `[prefix]:project_get` (V1: `get_project`) with `name: "projects/{id}"` to get:
     - `designTheme` object with color mode, fonts, roundness, custom colors
     - Project-level design guidelines and descriptions
     - Device type preferences and layout principles

## Apply the design

- Compare the palette, typography, spacing, corners and component states with the current theme.
- Map each change to a shadcn/ui semantic variable or variant. Flag conflicting choices.
- Keep the root document's YAML tokens and short usage rules together. Omit project IDs and asset URLs.
- For an audit, report differences. For a requested update, edit the root document and run `pnpm lint:design`.
