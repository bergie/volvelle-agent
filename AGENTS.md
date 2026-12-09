This repository contains the Volvelle agent assistant
- Specifications and documentation (in Markdown)
- Agent implementation in JavaScript

Implementation should be done in idiomatic modern JS with ES Modules. See `../noflo` for more direct guidance.

We should generally avoid 3rd party dependencies. Any dependencies used here must be vendored into the repository. Network installations should only be needed for updating/adding dependencies.

In this repository coding agents _are_ allowed to make commits. Each commit must be atomic, keep the build green, and the commit message must be a short clear single-liner.

- Kelvin degrees are stamped at first release; until the stamp the layer is in flux and `SPEC.md` says so in its header. Do not write new normative clauses that presume an already-stamped freeze: interim mechanisms must be marked interim (SD7 pattern) and scheduled for removal before the stamp.
- 🚫 **Never** re-vendor, update, adapt to, or contribute changes to any upstream dependency on your own initiative — every upstream-facing change is a **user decision**: it typically requires conversations with maintainers and an upstream PR process, and `utility.md` §6.6 already pins re-vendoring as a deliberate act. This covers every vendored dependency equally: observed upstream drift is flagged to the user, never acted on unilaterally.
