# Third-party notices

This file records third-party projects that this repository references **behaviorally** while
building its social capture and import support. For each project it gives the upstream link, the
license observed at the time of writing, and what this repository does and does not use.

> **No source code was copied.** The social adapters in this repository are independent
> implementations written from behavioral specifications and self-authored fixtures. No
> upstream source file, comment, test, fixture or asset is included, vendored, forked or
> distributed here.

> **Not legal advice.** This file is an engineering record, not a legal opinion. It does not
> constitute or imply legal clearance for any upstream project, license, data source or platform
> term. Review licenses and platform terms with counsel before commercial distribution,
> redistribution or any use that implicates them.

## Upstream projects

| Project       | License                          | Link                                                      | How we use it                                                                                                           |
| ------------- | -------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Zeeschuimer   | MPL-2.0                          | <https://github.com/digitalmethodsinitiative/zeeschuimer> | Behavior and NDJSON export format reference; user-exported files are imported as data. Not bundled, forked or modified. |
| 4CAT          | MPL-2.0                          | <https://github.com/digitalmethodsinitiative/4cat>        | Conceptual reference for dataset import and analysis workflow. Not embedded or invoked.                                 |
| yt-dlp        | Unlicense                        | <https://github.com/yt-dlp/yt-dlp>                        | Reference for public YouTube metadata fields and error categories. Not a dependency.                                    |
| gallery-dl    | GPL-2.0                          | <https://github.com/mikf/gallery-dl>                      | High-level media and pagination behavior reference only. Not bundled, not invoked, not distributed.                     |
| Instaloader   | MIT                              | <https://github.com/instaloader/instaloader>              | Reference for Instagram field inventory and rate-limit behavior. Not a dependency; no sessions or cookies are handled.  |
| snscrape      | GPL-3.0                          | <https://github.com/JustAnotherArchivist/snscrape>        | Historical reference only (credential-less X collection no longer works). Not used at runtime.                          |
| InsightSocial | No license (all rights reserved) | No source relied upon                                     | Product-shape reference only. No code, UI, schema or assets used.                                                       |

## Per-project notices

### Zeeschuimer — MPL-2.0

Copyright belongs to the Zeeschuimer authors and contributors. We reference the NDJSON line
format and `__import_meta` fields that Zeeschuimer emits, and the documented limits of its
user-assisted capture model. We do not copy, modify or redistribute its extension code. MPL-2.0
is file-level copyleft; because no upstream file is included, no MPL-licensed file is
distributed with this project. License text: <https://www.mozilla.org/en-US/MPL/2.0/>.

### 4CAT — MPL-2.0

Copyright belongs to the 4CAT authors and contributors. We reference concepts of importing a
capture as a dataset and running analysis steps over it. We do not copy its processors, database
schema, queue, UI, tests or documentation text, and 4CAT is not deployed with this project.

### yt-dlp — Unlicense

yt-dlp is released into the public domain under the Unlicense. We reference the public inventory
of YouTube metadata and the categories of availability errors. We do not copy extractors,
player/signature handling, option names or tests, and yt-dlp is not a dependency. License text:
<https://unlicense.org/>.

### gallery-dl — GPL-2.0

Copyright belongs to the gallery-dl authors and contributors. We reference only high-level
observable behavior (multiple media per post, resolution variants, cursor pagination). We do not
copy or distribute any part of gallery-dl, including its configuration DSL, and it is not
bundled or invoked. GPL-2.0 text: <https://www.gnu.org/licenses/old-licenses/gpl-2.0.html>.

### Instaloader — MIT

Copyright belongs to the Instaloader authors and contributors. We reference Instagram field
names and the practical rate-limit behavior of authenticated access. We do not copy its code or
tests, do not read or store cookies, session files or tokens, and do not implement login.
License text: <https://opensource.org/license/mit>.

### snscrape — GPL-3.0

Copyright belongs to the snscrape authors and contributors. It is cited only as historical
evidence that credential-less X collection broke, which is why X support is disabled by default.
No code is used or distributed. GPL-3.0 text:
<https://www.gnu.org/licenses/gpl-3.0.html>.

### InsightSocial — no license

No license grant was found for this project at the time of review, so the default of all rights
reserved applies. It is treated as a product-shape reference only. No code, UI, schema, copy or
asset from it is used, and it is not a dependency.

## Data, not code

Files exported by Zeeschuimer (or any other tool) and imported by a user are data, not source
code. Importing them does not incorporate the exporting tool into this project. Such files
remain subject to the platform terms that applied when the data was collected, and to the
user's own obligations.

## Reporting

If you believe this repository contains material that should be attributed or removed, open an
issue describing the file and the upstream work. We will review and act.

_Last updated: 2026-12-12._
