# Performance limits

Logwell must stay fast at 50,000 tasks. The limits harness finds how far each kind of data can grow in real Obsidian before the plugin slows or breaks. The unit perf tests guard the paths that scale with the task count on every test run.

Logwell's one enforced cap is on lists synced with TickTick: an add past 999 open tasks is refused. Any other cap would be based on these numbers. Rerun both checks after any change to a path that scales with the number of tasks.

## Method

The harness grows one dimension at a time and keeps everything else at the baseline: 500 tasks, 10 lists, 20 tags, 5 habits and 200 focus records. The matrix has 13 dimensions of 5 steps each, such as `tasks_total` from 1,000 to 50,000.

For each row of [`tests/limits/limits-matrix.csv`](../../tests/limits/limits-matrix.csv), the harness:

1. Builds a valid, deterministic database with that count through the project's own serializer (`e2e-tests/limits/generate.ts`).
2. Resets the sandboxed vault (a copy of `test-vault/`), writes the database into it and sets a 1400 by 900 window.
3. Opens the database 20 times, closed in between. Closing is not timed, and the backups are removed in between, so every open has the same work to do. The last one stays open.
4. Runs 20 rounds (`e2e-tests/limits/plan.ts`). Each round goes back to the same starting view, not timed: the Today list, no popover, no selected task, the calendar on Week. It completes one task and times the save, so the data changes and no view can answer from an unchanged cache. Then it does every step of the row's `views_to_check` once and times it.
5. Classifies the row (`e2e-tests/limits/classify.ts`) and writes it back into the CSV at once, so an interrupted run keeps what it has.

Every time is taken inside the Obsidian window (`e2e-tests/limits/renderer.ts`), so WebDriver round trips never count. Before each clock starts, the harness waits, not timed, until the window has reacted without a stall for 120 ms, so no time holds work that the action before it left behind. A window that stays busy fails the row. Each clock stops two animation frames after the view appears, so layout and paint are included, with a floor of one to two frames of the screen: about 17 to 33 ms at 60 Hz and half of that at 120 Hz. A step whose result is on screen before its click fails the row, since the clock would measure nothing.

p50, p75 and p90 are the times that 50, 75 and 90 percent of the repeats did not go over. A row is judged by p75, so one hiccup does not decide it.

```mermaid
flowchart LR
  A[limits-matrix.csv row] --> B[generate.ts generateDb]
  B --> C[sandboxed vault]
  C --> D[renderer.ts open, reset, save, step]
  D --> E[classify.ts classify]
  E --> F[limits-matrix.csv]
  D --> G[.notes/limits/shots]
```

| Column | What it holds |
| --- | --- |
| `db_size_kb` | The size of the generated database file. |
| `open_ms` | From `setActiveDatabase` to the first rendered Today view, at p75. |
| `save_ms` | Completing one task until the store is no longer dirty, so the write reached the file, at p75. |
| `render_ms` | The p75 of the slowest counted view in `views_to_check`. Each view is worked out on its own, never all views mixed. |
| `open_p50`, `open_p90`, `save_p50`, `save_p90`, `render_p50`, `render_p90` | p50 and p90 of the same times. The render columns belong to the view that gave `render_ms`. |
| `repeats` | How often each time was to be measured. A row that failed holds fewer times, and `notes` says where it stopped. 1 marks a single measurement from before. |
| `ui_ok` | `yes` or `no`, filled in by hand from the screenshots. |
| `result` | `pass`, `slow`, `broke` or `skipped`. |
| `notes`, `version`, `device`, `date` | Context: data summary, the first open, save and view times (the first click after opening is often the slowest), the p75 of every view and the view that gave `render_ms`, manifest version plus `+main`, processor and memory, day. |

Once a dimension breaks, the harness skips its larger steps. Screenshots go to `.notes/limits/shots/`, which is gitignored.

## Budgets

| Time | Pass | Slow | Broke |
| --- | --- | --- | --- |
| `open_ms` | up to 1,000 ms | up to 3,000 ms | over 3,000 ms |
| `render_ms`, a click that changes what you see | up to 200 ms | up to 500 ms | over 500 ms |
| `save_ms`, in the background | up to 200 ms | up to 600 ms | over 600 ms |
| Smooth: scrolling, dragging and sync, only in the profiler | up to 50 ms | up to 200 ms | over 200 ms |

Each limit is included: exactly 200 ms passes. The click limits are those of Interaction to Next Paint (INP, how long until the screen answers a click). Opening and saving have our own limits. INP is defined for real visits, and this test only takes its limits and its way of timing. The clock here also waits until the new view is there and two frames have passed, so these times are a little stricter.

Smooth is not how long something takes. It is the longest stretch in which the window could not react. Both of its numbers are our own: 50 ms is what browsers call a long task, and 200 ms is as long as a click may take. Browsers report no stretch under 50 ms, so the profiler then says "under 50 ms".

A row passes when all three times pass. It is broke when any time is over its broke limit, or on an error, a freeze or a timeout: each action has 60 s, and all the repeats of a row have 10 minutes together. A row with `ui_ok` set to `no` (something overflows, overlaps, is cut off or unreachable) is also broke, but `classify` cannot see that: change its `result` by hand.

The limit of a dimension is its last `pass` step, rounded down. Between the last `pass` and the first `broke`, Logwell would warn instead of refusing.

## What the unit perf tests cover

These run in `npm test`, in Node or happy-dom, not in Obsidian. The timed ones live in their own vitest project (`perf`: `tests/perf`, `tests/ui/performance.test.tsx`), which `npm test` runs after the unit and tool tests, one file at a time, so parallel test files do not skew the timings. No test asserts an absolute time, since a time depends on how busy the machine is: a test compares two times measured in the same run (how a time grows with the input, or a path against the same work done another way), or only logs its times. The exact checks are counts: passes over the task map, queries, listings, reads and requests. `CHECKPOINT_PERF_LOG=1` prints the measured times; the helpers are in `tests/perf/measure.ts`.

| Test | What it checks |
| --- | --- |
| `tests/perf/persistence.test.ts` | Load and one saved edit at 5,000 tasks, 20,000 check-ins and 5,000 focus sessions, through the real store. The times are logged (load about 100 to 140 ms, a saved edit 6 to 19 ms); the limits harness holds the open and save budgets. |
| `tests/perf/recurrence.test.ts` | Today, Upcoming and the sidebar counts with 500 of 5,000 tasks repeating: four times the tasks take under ten times as long. The next dates of a repeat take no longer with a far end date or a wide interval, and under 5 ms each with an end after 999 times (#247). The dates an edit would give grow linearly with the tasks. Each view's time is logged. |
| `tests/perf/habits.test.ts` | Habit index and streaks of 20 habits: 20,000 check-ins take under eight times as long as 5,000. |
| `tests/perf/repeat-preview.test.ts` | A calendar month of 500 daily repeating tasks, half of them timed, takes no longer when they were left untouched for ten years than when they start today, and four times the tasks take under ten times as long. |
| `tests/perf/repeat-conversion.test.ts` | Converting the repeating tasks of an older file: 50,000 tasks, 500 of them done every day for three years, take under ten times as long as a quarter of both. The sizes of the file before and after are logged. |
| `tests/perf/quick-add-repeats.test.ts` | Quick Add on long runs of repeat words (`every every …`, `on mondays …`): 20,000 characters take under eight times as long as 5,000, where parsing that grows with the square would take sixteen. |
| `tests/perf/tags.test.ts` | Tag labels for 50,000 rows: a tags change redraws no row whose labels stay the same, and four times the tags take about as long (one pass over the tags, a lookup per row). Renaming or deleting a parent tag on 5,000 of 50,000 tasks, and its Undo, are logged. |
| `tests/perf/task-blocks.test.ts` | Ten task blocks over 50,000 tasks: one change wakes only the blocks it can affect (counted per block), and a block with a tag list and both date keys makes one pass over the tasks. Times are logged. |
| `tests/perf/task-block-redraw.test.ts` | A task block's redraw at 50,000 tasks with parents and subtasks: a rename of a shown task makes only the command's pass and one query pass per block (`blockQuery.ts`), none for subtask counts, which come from `TaskIndex.subtaskCounts()`; completing a held parent keeps its "1/1" badge with no pass in the block; the index is not rebuilt. Ten affected blocks make no pass of their own either. Command to DOM in happy-dom, logged: two blocks about 6.5 ms, ten affected blocks about 15 ms. Measured and not done: narrowing a list block's query through the task index (about 2 to 0.5 ms per block, about 3% of the budget; no candidate set exists for priority, due or quadrant). |
| `tests/perf/search-notes.test.ts` | Search with "Also search description notes" on, 50,000 tasks of which 5,000 link a note: 20 commits that change no note link read no note, and finding the linked notes takes one pass over the tasks (about 4 ms here, logged). |
| `tests/perf/backups.test.ts` | Measures the backup retention pass after a save. 50 saves with no snapshot due list the snapshots folder 50 times (1 per save). One retention pass over a folder at its limits (17 snapshots) takes about 0.08 ms of CPU in memory; a disk listing with one stat per file takes about 0.21 ms. The listing count is checked; the times are logged. |
| `tests/perf/save.test.ts` | Measures the id sort inside a save at 50,000 tasks. Serializing after a one-task edit takes about 9 ms when the task map is in file order (as after opening), of which the id sort is about 1 ms; with ids inserted in random order (worst case) it takes about 21 ms, of which the sort is about 11 ms. A save through the store takes about 14 ms. One edit builds one new record line. The line count is checked; the times are logged. |
| `tests/perf/tasks-view-edit.test.ts` | Measures one task edit with the Tasks view open at 50,000 tasks. The Inbox and the measured list hold completed subtasks under open parents and completed tasks of their own. `buildList` (the open rows and the Completed group from one filtering of the view's candidates from the task index) after the edit takes about 6 ms for the Inbox (22,500 rows, 2,500 of them completed subtasks under their parent, and 2,500 in the Completed group; its candidates are half the tasks, and making the rows is most of the time; it was about 11 ms while the rows were sorted on every build, with sort keys in a different order than the tasks were made), 6.2 ms for the Inbox with a search that leaves the subtasks' parents out (the 2,500 subtasks go to the Completed group; it was 7 ms), 0.7 ms for Today (it was 3.3 ms; 2,500 dated tasks are its candidates) and 1.3 ms for a list (3,750 rows, 1,250 in the Completed group; it was 3.5 ms). Reading every task instead takes about 12.4, 8.3, 4.5 and 4.3 ms. No list orders its rows: the task index keeps each list's tasks in sort order, the candidates of the Inbox and of a list come in that order, and `arrangeHierarchy` skips its sorts (`presorted`). A change event that moves more than 64 places of one list's order (a list deleted or restored, a list re-keyed) drops that order and it is sorted again on the next read: deleting a list of 25,000 tasks with the Inbox and the list viewed takes about 22 ms and its Undo about 24 ms (14 and 25 ms with no order kept; about 530 and 700 ms when every task was moved in the orders one by one). The sidebar counts take about 0.5 ms (about 2.3 ms reading every task). The edit command makes 1 full pass over the task map (the command's copy of it), and the section's redraw makes none: the just-completed rows read the store's changes since the last redraw (`changesSince`) and the subtask counts come from the task index (it was 2 passes for those two, and 4 before the index). The redraw takes about 16 ms (Inbox) and 6 ms (Today) in happy-dom (about 19 and 10 with those two passes, on the same machine). With the index and without, every result is checked equal. After a task is completed and saved, Today reads from the index in about 0.75 ms (about 5.9 ms reading every task) and the save builds nothing again. The pass and ordering counts and the Completed group sizes are asserted. The times with the index are compared with reading every task in the same run (the Inbox under 1.5 of it, Today under 0.5, a list under 0.6, the sidebar counts under 0.5), and the list delete and its Undo with the cost without kept orders (under four times it, plus 100 ms). The Undo of a new list checks that no task uses it through the task index (#72, #215): under 1 ms at 50,000 tasks (about 10 ms when it read every task), asserted as no pass and under 100 ms. |
| `tests/perf/references.test.ts` | The reference check of each commit and Undo (#215) at 50,000 tasks with the task index built: one task edit (check 0.03 ms), Complete all of 500 subtasks (0.25 ms), the delete of a list of 25,000 tasks (about 10 ms of a 40 ms command) and its Undo (about 4 ms of 27 ms) make no pass over the task map for it, and the index is never built for it; the Undo is asserted under 100 ms. Without the index the delete's check reads the tasks once (about 12 ms). |
| `tests/perf/views-edit.test.ts` | Measures one task edit at 50,000 tasks (the same state, `tests/perf/view-edit-fixture.ts`) with the calendar, the Eisenhower matrix or Search open: the calendar's tasks and Unscheduled count with the default menu take about 1.1 ms with the week (6 ms reading every task; 11.5 ms before, when the drawer's rows were made on every change) and 1.9 ms with the month (5.7 ms); the calendar's redraw makes no pass over the task map with the drawer closed, and one with it open (the drawer lists every open task without a date). The matrix of one list reads that list's 5,000 tasks, about 1.4 ms (3 ms reading every task); by default the matrix shows every task, about 10 ms either way, one pass. The open tasks' set is read only when it holds at most half of all tasks (here 90% are open: every task is read). Search reads every title once per change while shown, and no task on a redraw without a change or while hidden. A letter that finds 11,000 to 50,000 tasks takes one pass and draws fewer than 100 rows, also with the Completed group open; its times are logged (about 10 to 30 ms, in happy-dom). Times are compared with the full read in the same run (the calendar under 0.6 of it, and under 0.5 of the calendar's work before the index); the matrix has no time ratio, since the index saves it too little to measure. The pass counts are exact. |
| `tests/perf/sync.test.ts` | A TickTick sync of 9 lists of 999 tasks with no change sends and writes nothing, and reads each sync note once. In 50,000 tasks a sync touches only the linked tasks, with at most one full pass (the command's copy of the task map), and checking the 999 open-task cap makes none. Hashing the synced fields of 50,000 tasks takes under three times a reference doing the same kind of work. Sync and date mapping times are logged. |
| `tests/perf/sync-redraws.test.tsx` | A TickTick sync that pulls 100 changes into 50,000 tasks redraws the app once, for all its commands together, and does not draw a hidden calendar. The redraws are counted; the time is logged. |
| `tests/ui/performance.test.tsx` | The Inbox at 5,000 tasks: a constant number of task map scans, and its query and render take under eight times as long as at 1,250 tasks. The Habits page and the Today block with 20,000 check-ins draw their rows; their times are logged. |
| `tests/ui/perf-renders.test.tsx` | One change renders the Tasks section once and redraws only the rows whose inputs changed; a hidden Search searches nothing, a shown one once per change and not on a render without one. |
| `tests/ui/perf-virtual-list.test.tsx`, `perf-virtual-board.test.tsx`, `perf-virtual-app.test.tsx`, `perf-virtual-matrix.test.tsx` | Above 150 rows (`VIRTUAL_THRESHOLD` in `src/ui/virtual.ts`), task lists (Search included), board columns and matrix quadrants draw only the rows near the viewport, including arrow-key navigation across windowing edges, both ends, and nested subtasks on the board, and the lingering hold on completion. The matrix draws fewer than 300 cards of 50,000, in a wide and in a narrow pane. |
| `tests/ui/perf-layout-reads.test.tsx` | Quick Add reads its input's scroll position only when its own text changes. |

`tests/limits/limits.test.ts` checks the harness itself: the matrix shape, the CSV round trip, the generated databases, the percentiles and `classify`. `tests/ui/limits-renderer.test.ts` (in the `tools` project, with the other `limits-` tests) runs the renderer, every view plan and every action of the profiler against the app, without Obsidian. `tests/limits/profiler.test.ts` checks the profiler's numbers and report on small recordings with known answers, and `tests/scripts/profile.test.ts` its command line.

The task index check in `tests/app/task-index.test.ts` (a unit test, not in the `perf` project) runs 300 seeded commands. After every step it compares the index, each list's order, the sidebar and subtask counts and the change feed with a fresh build. Every 10th step and on the last, it also compares every view, board, calendar and matrix built with the index against the full read. The runs that break the index on purpose, to show the check catches it, run only with `CHECKPOINT_TAMPER_CHECKS=1`. Run them after changing that check or the index's `verify`.

## Run the checks

Use a quiet machine, one run at a time, and keep the mouse off the Obsidian window. A laptop must be plugged in. A full run is 65 rows of about 30 seconds or more each, so plan for about 45 minutes.

1. Keep the latest run: `mkdir -p docs/development/performance/results/<YYYY-MM-DD>-<label>`, then copy `tests/limits/limits-matrix.csv` into it. The harness overwrites that file.
2. Run the unit perf tests: `npx vitest run --project perf` and `npx vitest run tests/ui/perf-renders tests/ui/perf-virtual-list tests/ui/limits-renderer tests/limits`.
3. Build the release bundle and run the matrix:
   `npm run build && npx wdio run ./wdio.conf.mts --spec ./e2e-tests/limits/limits.e2e.ts`.
   The harness is not part of `npm run e2e`. To run part of it, set `LIMITS_MAX_STEP` (the highest step, default 5) or `LIMITS_ONLY` (a comma list of dimensions). `LIMITS_REPEATS` sets how often each time is measured, 20 by default. Fewer is only for trying the harness out.
4. Read the summary the run prints, and open the screenshots in `.notes/limits/shots/`: `<dimension>-<step>.png` is each row's slowest view.
5. Set `ui_ok` to `yes` or `no` for every measured row in the CSV. The harness keeps whatever `ui_ok` held before, so check every row. Change `result` to `broke` where `ui_ok` is `no`.
6. Compare with the run you archived in step 1: `git diff --no-index --word-diff docs/development/performance/results/<YYYY-MM-DD>-<label>/limits-matrix.csv tests/limits/limits-matrix.csv`. The CSV writer keeps the quoting, so the diff shows only measured cells. A single row that moves while its neighbours do not is noise: rerun it with `LIMITS_ONLY`.
7. To rank the actions, or to see where the time of a slow one goes, use the profiler: [Find a bottleneck](#find-a-bottleneck).
8. Update the latest results below and add a line for the archived run under older runs.

## Find a bottleneck

The profiler works in real Obsidian and in two steps. First the overview shows which actions are slow. Then you zoom in on one, and it says where the time goes. The same rules hold as above: a quiet machine, plugged in, and no mouse on the window.

### Start with the overview

```
npm run profile -- --all
npm run profile -- --all --data everything:1000 --repeats 2
```

It does all the actions, from opening a page to dragging a task, on one heavy database and ranks them by how much of their limit they use. The first lines of the report say how many actions are over their limit and name the worst three, or say that none is. They also name the one that comes closest to its limit. Below them is the command that zooms in on each of the slowest three. The second command is a quick try on small data.

The data are called `everything`: 50,000 tasks and a lot of every other kind of data, all in one database. Nearly every task has a title of its own, as in real use. They are no row of the matrix.

The database is opened 5 times first. Then come 10 rounds on one open database. A round does every action once, from the same starting view and from a quiet window, and puts back what it changed right after it. `--repeats` takes up to 20 rounds. An action that took over 2 seconds in a round is measured only 3 times. The table says so when an action has another number of repeats than the rest. Two things stay until the end: the task that the save completed, and the link of the list that syncs. Nothing is recorded, and the build is the normal one. The whole run should take 12 to 14 minutes.

Pages stay loaded after they were opened. So from the second round on, the times include what the hidden pages cost, as in a long session. The first time of a page can be much shorter than the later ones.

- An action that fails is listed with its error, and the others go on. The command then ends with a failure.
- The results are written after every round. After Ctrl+C there is still a report of the finished rounds.
- A sync talks to a stand-in for TickTick inside the window. No request leaves the computer, and the action fails if one tries to.
- A script does the scrolling, frame by frame. The real pointer does the dragging.

### Zoom in on one action

```
npm run profile -- calendar-month
npm run profile -- calendar-month --data everything:50000
```

`--data` takes a dimension and one of its counts from the matrix, or `everything`. Without it, the action uses the largest data it depends on. Some actions, such as those that change a task, only work on `everything`. `npm run profile` alone lists the actions. `--memory` always records memory. An action is measured 20 times, whatever it takes. `--repeats 3` makes a quick try, which is too few to trust.

The command makes an unminified build, opens Obsidian, writes the report and puts the normal build back, also after a failure or Ctrl+C. Its times can differ a little from the overview: the build is another one, and a task is completed before every repeat instead of once per round.

The output is in `.notes/limits/profiles/<action>-<dimension>-<count>/`, which is gitignored. `report.md` shows, in this order:

1. The answer: how long the action takes, against its limit, and the function behind it with its file and line. A function is named only when it is on top in at least 4 of 5 recordings and has at least 10% of the time. When half of its time or more is layout it forces, the answer says so, since the page's size and styles may then be the cause as much as the function. Otherwise the report says that the time is spread out, or that most of it is waiting.
2. What the time went to: our code, libraries, Obsidian, style and layout, painting, memory cleanup, waiting for the file, other waiting. What has no name is "unknown". When the window was busy for 10 ms or more in the 0.2 s after the result, a line says for how long and which function took the most of it. That work is in no time of the action, but it can hold up the next click.
3. The 10 functions with the most time of their own, and the 10 with the most time including what they call.
4. The path of calls that leads to the top function.
5. Layout forced by a function, garbage by function, and stretches of 50 ms or more in which the window could not react.

Each kind of recording slows the app down, so each one has its own pass:

| Pass | Repeats | What it gives |
| --- | ---: | --- |
| Plain | 20 | The real time. Nothing is recorded. |
| Recorded | 5 | Where the time goes, from a trace with a sample of the running function about every 0.5 ms. |
| Memory | 3 | Which functions create garbage. Only with `--memory`, or when cleanup takes 15% of the time or more. |
| Counted | 2 | How often each function ran, and in a second repeat the busiest block inside it. |

The engine merges some short functions into the function that calls them. The samples cannot tell the two apart then, so the time counts for the caller. If the function that is named does little itself, look at what it calls.

Every repeat is a round of the limits harness: from the same view, with one more task completed, and from a quiet window. The plain pass measures views, opening and saving just as the harness does, so the two agree.

Runs are counted in one repeat of their own. A question mark means that the function is not in the plugin, or did not run in that repeat.

To look closer by hand, open a recording (`<action>-1.json` and so on) in Chrome: developer tools, **Performance**, **Load profile**. The action lies between the marks `logwell:start` and `logwell:end`.

`npm run profile -- --self-test` checks the profiler itself. It plants a busy function, layout forced in a loop and a wait of 100 ms, and fails when one of them is not found.

### Add an action

Every action is one row of `e2e-tests/limits/actions.ts`, for the overview and for zooming in. A new kind of click is a new step in `renderer.ts`. A test fails when a page or a sidebar view has no action. `tests/ui/limits-*.test.ts` run every action twice without Obsidian, except the ones that need a real pointer or a note.

The other parts are in `e2e-tests/limits/`: `obsidian.ts` (what the limits harness and the profiler both do in Obsidian), `record.ts` (the passes), `analyze.ts` (recordings to numbers), `sync-fake.ts` (the stand-in for TickTick), `overview.ts` (the rounds), `report.ts` and `self-test.ts`.

## Latest results

These numbers are single measurements judged by the older limits. They are replaced after the new run.

[`tests/limits/limits-matrix.csv`](../../tests/limits/limits-matrix.csv) holds the latest run, and `tests/limits/limits.test.ts` reads it. Run of 2026-10-08 (machine in the `device` column), TickTick sync off: all 65 rows pass and the UI holds at every size.

| Dimension | Largest step | File KB | Open | Save | Render |
| --- | ---: | ---: | ---: | ---: | ---: |
| `tasks_total` | 50,000 | 16,133 | 503 | 156 | 52 |
| `tasks_in_one_list` | 5,000 | 2,103 | 74 | 21 | 28 |
| `repeating_tasks` | 5,000 | 3,725 | 112 | 32 | 287 |
| `calendar_month` | 2,000 | 1,033 | 51 | 14 | 82 |
| `checkins` | 100,000 | 20,292 | 342 | 81 | 16 |
| `focus_sessions` | 50,000 | 21,751 | 677 | 83 | 15 |

Times are in ms. The other seven dimensions pass with every time under 110 ms.

Findings:

- No dimension broke, so every limit, 50,000 tasks included, lies above the measured range. `tasks_total` has the highest save time (156 ms) and the second-highest open time, after `focus_sessions`. Saving rewrites the whole file, so `save_ms` grows with the task count.
- Repeating tasks are the slowest dimension: 5,000 of them render in about 290 ms, on the 300 ms limit. Noise moves it between `pass` and `slow`.
- File size alone is not the bottleneck: 100,000 check-ins (20 MB) open in 342 ms.
- The harness has no rows for task blocks or a running sync; the unit perf tests cover them, and the profiler measures both.

## Older runs

| Run | What changed | Pass / slow / broke | 50,000 tasks: open / save / render (ms) |
| --- | --- | --- | --- |
| Baseline | First run. | 59 / 5 / 1 | 2,380 / 1,566 / 1,513, broke |
| Release A | Cached date math, one render pass per change, memoized rows. | 61 / 3 / 1 | 1,344 / 236 / 1,057, broke |
| Release B | Windowed lists and board columns above 150 rows. | 64 / 1 / 0 | 516 / 167 / 54, pass |
| Release C | Task blocks in notes; a regression check. | 65 / 0 / 0 | 500 / 156 / 55, pass |
| 2026-10-08, one measurement | The last run with one measurement of each time and the older limits. | 65 / 0 / 0 | 503 / 156 / 52, pass |
