# Dependency advisories

Reviewed 23 December 2026 with `npm audit`. Review again before each deployment and at least monthly.

## Fixed

| Package | Change | Why it is safe |
|---|---|---|
| `next` | 15.5.29 → 15.5.31 | Patch release of the version in use |
| `postcss` (inside `next`) | 8.4.31 → 8.5.34, by an override | Same major version, already used by the project's own styles; production build checked |
| `zod` | 3.25.76 → 4.6.7 | Major version. Only the application itself uses it, in six files; no other package does. No code change was needed. See below |
| `image-size` (inside `pptxgenjs`) | 1.2.1 → 2.4.0, by an override | `pptxgenjs` lists this package but its code never loads it; PowerPoint export checked |

The overrides are in `package.json`. Remove each one when `next` or `pptxgenjs` requires a fixed version itself.

## Remaining

### `xlsx` 0.18.5 — high, development only

No fixed version is published on npm.

- **Exposure: none in the running application.** It is a development dependency, used only by the manual Semrush import script.
- **Mitigation:** import only files exported from your own Semrush account.
- **Next step:** replace it if the import is needed regularly.

`npm audit fix --force` was not used. `npm audit --omit=dev` reports no known vulnerabilities.

## The `zod` advisory

[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) (CVE-2023-54404, high, denial of service) affects every version before 4.6.6. No fixed 3.x version exists. Validating a very long list records one problem for every invalid element, even when the list has a maximum length, until memory runs out.

The application was exposed, but only to signed-in users: `/api/data` and `/api/export/pptx` validate a report specification with lists of slides and metrics. The other schemas check short addresses, small bodies or the limited output of Claude. Measured with the real specification:

| Request | 3.25.76 | 4.6.7 |
|---|---|---|
| 4 MB, 2,000,000 invalid slides | 6.3 s, 572 MB | 13 ms, no measurable memory |
| 1 MB, 400,000 invalid metrics | 2.5 s, 473 MB | 7 ms, no measurable memory |
