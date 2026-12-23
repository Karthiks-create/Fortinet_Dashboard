# Dependency advisories

Reviewed 23 December 2026 with `npm audit`. Review again before each deployment and at least monthly.

## Fixed

| Package | Change | Why it is safe |
|---|---|---|
| `next` | 15.5.29 → 15.5.31 | Patch release of the version in use |
| `postcss` (inside `next`) | 8.4.31 → 8.5.34, by an override | Same major version, already used by the project's own styles; production build checked |
| `image-size` (inside `pptxgenjs`) | 1.2.1 → 2.4.0, by an override | `pptxgenjs` lists this package but its code never loads it; PowerPoint export checked |

The overrides are in `package.json`. Remove each one when `next` or `pptxgenjs` requires a fixed version itself.

## Remaining

### `zod` 3.25.76 — high, denial of service

[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5): validating a very large collection that has a size limit can use up memory. The fix requires version 4, a major upgrade that affects report validation and the tools offered to Claude.

- **Exposure: low.** Validation runs only for signed-in users, on report specifications and on the small tool inputs written by Claude. Claude's output is limited to 1,500 tokens.
- **Mitigation:** Nginx refuses request bodies over 1 MB, all of these routes require sign-in, and memory per process is limited.
- **Next step:** upgrade to version 4 as a separate, tested change.

### `xlsx` 0.18.5 — high, development only

No fixed version is published on npm.

- **Exposure: none in the running application.** It is a development dependency, used only by the manual Semrush import script.
- **Mitigation:** import only files exported from your own Semrush account.
- **Next step:** replace it if the import is needed regularly.

`npm audit fix --force` was not used: it would install new major versions of `next` and `zod`.
