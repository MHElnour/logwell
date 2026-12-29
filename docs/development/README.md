# Development

Welcome. These pages are for anyone who changes Logwell's code or docs. To use the plugin, read the [user guide](../README.md). What changed in each version is in the [release notes](../releases/README.md).

## Where to start

- To change code, read [`architecture.md`](architecture.md) first. It shows the parts of Logwell, how a change travels from a view to the file and back, and where to begin for common changes. It ends with a glossary.
- To release a version, read [`releasing.md`](releasing.md): the version numbers, the release notes rules and the steps.
- To work on speed, read [`performance.md`](performance.md): the budgets, how to measure and the latest results.

## Set up and check

CI uses Node.js 26. Clone the repository, then run `npm ci` to install the packages.

| Command | What it does |
|---|---|
| `npm run dev` | Builds `main.js` and builds it again after each change |
| `npm run build` | Builds `main.js` for release |
| `npm run test:changed` | A quick run of the unit tests your changes can affect, compared with `origin/main`. The tool tests run only when a file of those tools, the test settings or the packages changed |
| `npm test` | All unit and tool tests, then the speed tests |
| `npm run typecheck` | Checks the TypeScript types |
| `npm run lint` | Checks the code rules, with no warnings allowed |
| `npm run check:duplicates` | Fails when new code copies something `src/` already has |
| `npm run check:security` | Looks for known security problems in packages |
| `npm run e2e` | Builds, then runs the end-to-end tests in a real Obsidian window, which it downloads |

Before you open a pull request, run `typecheck`, `lint`, `check:duplicates`, `build`, `test` and `e2e`.

## Tests

Tests are grouped by feature: one file per feature or part of one (for example `tests/parsing/phrase-table.test.ts`, `tests/parsing/repeat-ends.test.ts`, `tests/ui/repeat-picker.test.tsx`), not one file per issue, milestone or review. A bug fix starts with a failing test in its feature's file, named with the issue number: `it("#88: …")`.

- Rules checked on the stylesheet as text go in the feature's `<feature>-styles` file (for example `tests/ui/calendar-styles.test.ts`, `tests/ui/repeat-styles.test.ts`).
- A feature gets a second file only when its tests need different module mocks (`vi.mock`), which apply to a whole file (for example `tests/obsidian/view-title.test.ts`, which replaces Obsidian's `FileView`).
- When files are merged, each keeps its hooks, helpers and state inside its own top-level `describe`, and the merged file uses `// @vitest-environment happy-dom` if any part needs a DOM.
- A test that fakes timers runs what is still pending (`await vi.runOnlyPendingTimersAsync()`) before `vi.useRealTimers()`, and every prototype or global patch is restored in the matching after-hook, so no test depends on the order of the others.
- The tests of the speed and duplicate-check tools are slow and have a project of their own, `tools`. `toolTests` in `vitest.config.ts` lists them, and `TOOL_PATHS` in `scripts/test-changed.mjs` names the files whose change makes `test:changed` run them: the tools' own, the test settings and the packages.
- Unit tests never go into the timed files (`tests/perf/`, `tests/ui/performance.test.tsx`). A timed test compares times measured in the same run or logs them, never a fixed number of milliseconds (`tests/perf/measure.ts`).

The unit suite runs a sample of the Quick Add repeat grammar grid (`tests/parsing/repeat-grammar-grid.ts`). The whole grid, every repeat form with every title, separator and follower in two zones (about 41,000 cases), runs on demand:

- `npm run test:parser-grid` runs the whole grid against the working tree, reads every everyday phrase once, and exits 1 if a case fails or a phrase throws.
- `node scripts/parser-oracle.mjs --compare <ref>` also reads every grid input with the parser at `<ref>` (a branch, tag or commit, such as `main`) and lists the inputs that read differently. Run it before and after a parser change to see every reading the change moves.
- The same comparison reads the everyday phrases in `tests/parsing/everyday-phrases.txt` (dates, times, ranges, lists, sections, tags, priorities, punctuation, quotes, both English locales): one phrase per line, `phrase<TAB>en-GB` for British English, a line starting with a hash and a space for a comment. Each phrase is read at Wednesday 2026-10-07 10:00 in three zones against a fixed vault (lists Inbox, Work, Home; section Admin in Work; tag home; no notes). The summary line `phrases: <n> inputs × 3 zones, <k> read differently` is followed, for each phrase that changed, by every field that differs (title, scheduled, deadline, planned duration, list, section, priority, repeat, tags, new tags, chips, blocking count) with the value at `<ref>` and here. The list stores no expected readings: it is a change detector, so check every difference by value and add a phrase to the list when a change touches a reading it does not cover.

## Where open work lives

Open work is tracked as GitHub issues, not in a file in the repository.
