# Architecture

Welcome. If you are new to the code, start here. This page shows the parts of Logwell, how a change travels from a click to the file and back to every view, and where to begin for common changes. What the plugin does, feature by feature, is in the [user guide](../README.md).

In the code, Logwell still has its earlier name, Checkpoint. The manifest id is `logwell`.

## Overview

Logwell is an Obsidian plugin for tasks, lists, a calendar, an Eisenhower matrix, a focus timer, habits and repeating tasks. It runs on computers and phones. A database is one `.cpbase` JSON file in the vault, shown in one Logwell tab.

The three diagrams below use the levels of the C4 model, a way of drawing software from far away to close up.

### Level 1: system context

This level shows Logwell and the people and programs around it.

```mermaid
---
title: Logwell and its surroundings
---
flowchart TD
  U[You] -->|manage tasks with| L[Logwell]
  L -->|runs inside| O[Obsidian]
  L -->|keeps its database in| V[Your vault]
  L -->|syncs with, if connected| T[TickTick]
  A[AI app on the same computer] -->|reads and changes tasks, if allowed| L
```

### Level 2: containers

This level shows each part that runs or stores something.

```mermaid
---
title: What runs and what stores
---
flowchart TD
  A[AI app] -->|calls over HTTP| S[Local server for AI apps]
  A -->|starts| E[Claude Desktop extension]
  E -->|forwards requests to| S
  P[Plugin inside Obsidian] -->|starts and stops| S
  P -->|loads and saves| D[(Database file .cpbase)]
  P -->|writes and recovers from| B[(Backups and journal)]
  P -->|reads and saves| C[(Plugin settings)]
  P -->|reads and saves| L[(Device storage)]
  P -->|syncs with| T[TickTick]
```

- The database file is in the vault. The backups and the journal (a short list of the latest saved changes) are in the `backups` folder of the plugin.
- The plugin settings are the plugin's `data.json` file.
- Device storage is kept by Obsidian on one device and is never in the database file. It holds things such as the running focus timer and AI app keys. The TickTick token is in Obsidian's secret storage.
- The local server is part of the plugin, and it runs only on computers, while it is switched on.

### Level 3: components

This level shows the layers inside the plugin, and which layer uses which. An arrow points from the code that imports to the code it imports.

```mermaid
---
title: The layers and their imports
---
flowchart TD
  O[obsidian] -->|uses| U[ui]
  O -->|uses| A[app]
  O -->|uses| P[persistence]
  O -->|uses| R[domain and parsing]
  U -->|uses| A
  U -->|uses| P
  U -->|uses| R
  A -->|uses| P
  A -->|uses| R
  P -->|uses| R
```

- `src/domain`: the product rules as pure functions and types. It has no clock and no I/O: the current time and day come in as arguments. It imports nothing above it (one type comes from `src/parsing`).
- `src/parsing`: the Quick Add parser and the task block parser. Pure, like `src/domain`, and it imports only `src/domain`.
- `src/persistence`: the file format, loading, saving, backups and recovery. It reaches files through the ports in `src/persistence/gateway.ts`, never through Obsidian. A port is an interface that a lower layer declares and `src/obsidian` implements.
- `src/app`: the services that change data, the command queue, Undo and the read selectors. It reaches Obsidian through the ports in `src/app/ports.ts`.
- `src/obsidian`: the adapters that implement those ports, the view, modals, settings, notices and the TickTick client.
- `src/ui`: the components (TSX). From `src/persistence` they take types and the backup definitions (`src/ui/DataSection.tsx`). They reach Obsidian only through `UiHost` (`src/ui/host.ts`) and never write storage.

`src/main.ts`, the plugin's entry point, is not in the picture. It imports from `obsidian`, `app`, `domain`, `persistence` and `ui`, and `src/obsidian` takes types from it. Only `src/obsidian` and `src/main.ts` import the `obsidian` package. The lint rules in `eslint.config.mjs` stop `domain`, `parsing`, `persistence` and `app` from importing `obsidian`, `src/obsidian` or `src/ui`, stop `ui` from importing `obsidian`, and stop `domain` and `parsing` from importing `persistence` or `app`.

## Start-up and session

The plugin opens one database at a time, the one named by the **Active database** setting. The open database with everything built around it is a session. A `DbSession` (`src/obsidian/session.ts`) owns it: it wires the store to the vault, builds the app services and maps store events to notices. Opens are queued (`queueOpen` in `src/main.ts`).

```mermaid
---
title: Opening a database
---
flowchart TD
  A[main.ts onload] -->|when the layout is ready| C[main.ts reopen]
  C -->|creates| D[session.ts DbSession]
  D -->|builds| E[CpbaseStore.ts]
  D -->|builds| F[App.ts CheckpointApp]
  D -->|builds| G[SyncService.ts]
  C -->|then calls| H[DbSession.open]
  H -->|then| I[DbSession.startSync]
  I -->|then emits| J[session event]
  J -->|heard by| K[CheckpointView.ts renderApp]
  K -->|draws| M[AppRoot.tsx]
```

`CheckpointApp` (`src/app/App.ts`) is the composition root of the app layer: one `AppStore` and every service, plus `queryContext()`, the context every view reads. A view whose file is not the active database shows **Make active** instead of the app.

Closing a session stops the TickTick and the calendar sync, lets a focus write finish, saves the note renames still queued (`NoteRenameTracker` in `src/app/noteRenames.ts`, reached as `app.noteRenames`, follows each note rename into the tasks' note paths) and closes the store, which saves what is pending.

A note rename during a switch reaches the database being closed (`closingSession` in `src/main.ts`); once its store has closed, the rename waits in its rename queue.

When Obsidian quits, the plugin's quit task saves the open session and any session a switch is closing or opening with `CpbaseStore.flushBeforeQuit`; like `close`, it keeps what cannot be written as a conflict copy. The task is added only when one of those databases has work left (`CpbaseStore.hasUnfinishedWork`), so Obsidian closes at once otherwise.

A database switch first waits for the sync requests in flight, at most `SYNC_CLOSE_WAIT_MS` (`DbSession.settleSync`); plugin unload does not wait, so closing stays synchronous there.

Once the plugin is unloaded no open runs, not even one queued before or a switch still closing the old database, and a session whose open fails is closed, so no session outlives the plugin or stays open unused.

## A change

Every write is one command: one call to `AppStore.run` in `src/app/store.ts`. A command saves once and undoes in one step, however many records it touches. The view calls a helper such as `toggleComplete` in `src/ui/actions.ts`, or a service method directly, and the service runs `store.run(label, tx => ...)`.

```mermaid
---
title: Writing, when a plain task is completed
---
flowchart TD
  A[TaskRow.tsx checkbox] -->|click| B[actions.ts toggleComplete]
  B -->|calls| C[TaskService.complete]
  C -->|calls| D[store.ts AppStore.run]
  D -->|queues in| E[events.ts CommandQueue]
  E -->|runs the command on| F[tx.ts Tx]
  F -->|finish commits to| G[CpbaseStore.commit]
  F -->|finish adds| H[Undo entry]
  F -->|finish emits| I[changed event]
```

```mermaid
---
title: Redrawing after the change
---
flowchart TD
  I[changed event] -->|updates| N[taskIndex.ts TaskIndex]
  I -->|re-renders through| J[hooks.ts useAppState]
  I -->|is kept in| O[change feed in store.ts]
  J -->|draws| K[TasksSection.tsx]
  K -->|reads buildList from| V[views.ts]
  V -->|takes candidates from| N
  P[useLingering.ts] -->|reads| O
  P -->|holds completed rows in| K
  K -->|shows| L[TaskList.tsx and VirtualRows.tsx]
  L -->|skips unchanged rows with| M[rowMemo.ts]
```

### The command

The `CommandQueue` (`src/app/events.ts`) runs one command at a time, in order. A read-only store refuses the command with `DomainError("ReadOnly")`. The command reads and writes through a `Tx` (`src/app/tx.ts`), a copy-on-write view of the state. `Tx.finish` keeps only records that are not the same object as before the command: it compares by identity, not by value, so a command that puts a fresh copy of an unchanged record writes it.

A command that wants to write nothing for a no-change edit returns before `tx.put`.

### Checking the links between records

Before the commit, `referenceProblems` (`src/persistence/references.ts`) checks the command's result against `REFERENCES`, the one table of links between records (a task's list, section, parent and tags; a section's list; the tags above a tag). It reads the records the command wrote and, for each record it removed, the records that point at it, which `TaskIndex` gives while it is built. Only the links the command breaks count: a record that held the same broken pointer before the command is not blamed for it.

A command that breaks a link is refused with `DomainError("ReferenceConflict")` and nothing is committed: `AppStore.referenceMode` is "enforce" by default, in Obsidian and in the tests, background commands and the TickTick pull included. With "report" the command is saved instead, unless no `onReferenceProblem` is set. `onReferenceProblem` is told in both modes whether the command was saved; the session logs the record ids to the console and shows its own notice only for a saved one. Undo runs the same check on the reverted state and always refuses (`UndoConflict`).

### Telling the views

Records are immutable: a change is a fresh object, and only the collections a command touched get a fresh map. Views and the serializer rely on that identity. `CpbaseStore.commit` swaps the state in memory at once and schedules the save, so views never wait for the file.

The store then emits `changed` (declared as `AppEvents` in `src/app/store.ts`, sent on the `EventBus` from `src/app/events.ts`). It carries the label and the change list: each record written, before and after. A reload or a full replace carries no list, which means anything may differ. A listener that throws never fails the command or stops the other listeners: `EventBus.onListenerError` gets the error, and the session shows it with `showError`. A note rename replayed from this device's saved queue, which has no caller waiting, reports its failure there too.

Listeners use the list to narrow their work: the task index (`src/app/taskIndex.ts`), the task block (`src/obsidian/dashboardBlock.ts`) and the TickTick scheduler.

The store also keeps the change lists of the last 64 `changed` events and counts the events (`AppStore.version`). `changesSince(version)` returns every change written since that count, oldest first, the records themselves; it returns nothing (`undefined`), never part of the list, when a reload or a replacement came in between or the count is older than the last 64 events.

A view that renders after several changes reads them from there: `useLingering` (`src/ui/useLingering.ts`) holds a task for its check animation when a change since its last render took it from open to completed, and releases one reopened, without a pass over every task. When the store cannot list the changes it holds nothing new (a task completed by a reload does not animate) and only releases held tasks that are open again. A hidden section looks at nothing; when shown again it starts from the current count.

### The task index

The task index (`TaskIndex`, built in `TaskService` and reached as `app.tasks.lists`) holds which tasks can be in each Tasks view: the tasks of each list, the dated tasks (a schedule or a deadline) for Today and Upcoming, the tasks of each tag, the completed tasks, the open tasks, the open counts of lists and tags, and the subtask counts of every parent.

It also keeps each list's tasks in sort order, built the first time the Inbox or a list is read and moved by a binary search after that (an order that one event moves more than 64 places of is dropped and sorted again on the next read), so the Inbox and list rows come out of `candidates` already in order and `arrangeHierarchy` does not sort them.

For each task in the change list it takes the record out as it was and puts it in as it is. A `changed` without a list drops it, and the next read builds it again in one pass. It is current while the store's task map is the one it describes, so a save (a new state with the same task map) keeps it. A `changed` whose command started from another task map (its `base`), or replaced a record other than the one the index holds, drops it too (a write that skipped the store); so does a read that finds another task map.

`buildList` and `buildBoard` filter only the view's candidates from it, and `sidebarCounts` reads its counts and counts Today and Upcoming over the dated tasks. The calendar and the Eisenhower matrix read their view menu's tasks through `menuTasks` (`src/app/views.ts`): `filterCandidates` gives the smallest of the index's sets that the menu's lists, tags and status allow, and for the calendar the dated tasks, but only a set that holds at most half of all tasks (reading a set costs more per task than reading the task map).

The calendar places the dated tasks and takes its Unscheduled count from the index's open tasks with the default menu (`calendarTasks`); it reads, sorts and makes the drawer's rows only while the drawer is open (`unscheduledTasks`). The matrix shows every task by default, so then it reads every task.

The subtask counts (`subtaskCounts()`, read by `useSubtaskCounts` in `src/ui/hooks.ts` and by a task block for its shown parents) never change once handed out: a change that moves a parent's count gives a new map in which only that parent has a new count object, so rows, which compare counts by value, and memos keyed on the map redraw only for that parent. Without an index both read every task: that path is the reference the index is tested against (`tests/app/task-index.test.ts`). The candidates may hold extra tasks, never fewer: each view still applies its full test.

The TickTick sync reads a linked list's tasks and the 999 open-task cap from the same index; `assertSyncedRoom` checks that cap at the end of every task command that can add open tasks to a list and of a list delete (`CategoryService.delete`, which receives the index).

`useAppState` (`src/ui/hooks.ts`) re-renders the app on every `status` event and every `changed` event, except one whose list holds only links and alters no mark (`isUnseenLinkChange` in `src/app/syncMarks.ts`; no mark shows a calendar link). A sync writes its links in commands of their own right after what it pulled, so it redraws the app once. `TasksSection.tsx`, `CalendarSection.tsx`, `MatrixSection.tsx` and `SearchSection.tsx` call the selectors in `src/app/views.ts` only while shown and only when the collections they read changed (Search checks every title, once per change), and `rowMemo.ts` skips every row whose inputs are the same.

### Undo

`AppStore.undo` pops the newest entry of the undo stack and restores the `before` values; `DomainError("UndoConflict")` is the refusal of an Undo whose record changed since, or whose removal would strand a tag in use. A read-only store refuses before taking the entry, so it stays; a conflict drops it. Each entry has an increasing id, and a notice undoes its own entry by that id.

Services return a `WriteResult` (`src/app/writes.ts`) with the command's label. A caller takes `store.undoMark()` right before the write; `notifyWrite` (`src/ui/writeNotice.ts`) hands the result and the mark to `ViewHost.notifyUndo` (`src/obsidian/host.ts`), which binds its Undo button with `undoFor(mark, label)` to the one entry pushed under that label since the mark (writes under other labels in between do not count; none or two or more bind nothing, and the button refuses). The button reverts that entry only while it is the newest, checked inside the command queue.

Maintenance writes pass `{ undoable: false }`. A command that passes `{ undoKeepsCalendarLinks: true }` writes a task and its calendar link in one commit, but only the task is in its Undo entry: Undo puts the task back and leaves the link as it is then. Logwell keeps the last 50 Undo steps. What Undo covers for a user is in [Undo](../tasks.md#undo).

## Saving, backups and recovery

`CpbaseStore` (`src/persistence/CpbaseStore.ts`) debounces the save, journals it, then writes the file with a compare-and-swap, so it never overwrites a version it has not seen. Its own write queue keeps saves, outside changes and restores apart.

```mermaid
---
title: Saving
---
flowchart TD
  A[CpbaseStore.commit] -->|calls| B[scheduleSave]
  B -->|after a short wait| C[CpbaseStore.saveNow]
  C -->|makes the text with| D[serializer.ts serializeDb]
  C -->|first writes to| E[journal and bases in backups.ts]
  C -->|then writes with| F[gateways.ts VaultDbFile.write]
  F -->|if written, then| G[snapshot and prune]
  F -->|if the file changed| H[CpbaseStore.applyExternal]
```

```mermaid
---
title: Opening and outside changes
---
flowchart TD
  I[vault modify event] -->|calls| J[handleExternalChange]
  J -->|queues| H[CpbaseStore.applyExternal]
  H -->|if both sides changed, calls| K[writeConflictCopy]
  K -->|then raises a conflict shown by| L[session.ts onStoreEvent]
  M[CpbaseStore.open] -->|calls| N[loadText]
  N -->|parses, migrates and checks with| V[validate.ts validateDb]
  N -->|if it fails, leads to| O[enterDamaged]
  O -->|reads backups with| R[recoverLatest]
  R -->|replays changes with| P[journal.ts replayJournal]
```

### Opening a file

On open, `loadText` parses the file, runs the steps in `src/persistence/migrations.ts` and validates every record with `validateDb` (`src/persistence/validate.ts`), which also repairs broken references: `repairReferences` does what each row of `REFERENCES` names for a record whose target is missing (`load`: a task to Inbox, to No section or to the top level; a section dropped; a missing tag, or a missing tag above a tag, recreated) and records the row's issue; the links the table keeps (a trashed task's list, section, parent and tags) stay as they are.

Files before schema 9 store a repeating task as a series, with its done, skipped and moved dates in collections of their own. Such a file is validated in that form (`OLD_FORMAT` in `src/persistence/oldRepeats.ts`), and only then are its repeating tasks converted (`withCurrentRepeats` in `CpbaseStore.ts`): `seriesNotes.ts` puts when each done date was due on its record and moves a task's note to its date, and `convertRepeats` (`repeatConversion.ts`) makes each repeating task a normal one and each done date a completed task of its own. Recovery from backups converts after it has replayed the journal in the old form, because the journal goes on from the file as the older version wrote it. The conversion is a load step and not a migration, because the date an open task is on depends on the clock, the display zone and the **Week starts on** setting. An imported backup is converted as of the day it was written. The upgrade notice counts what has no place in the new form.

A migrated or repaired file gets a snapshot first and a notice, and only a repair that changed something rewrites it. Only `issues` (what a repair changed) make the store rewrite the file, on open and on an outside reload, each with a `repaired` event; `notes` (a problem left as it is, such as two sections of one name in a list) only give a `noticed` event on open.

### Calendar links

Schema 9 also adds the collection `calendarLinks`: which calendar event belongs to which task. Since schema 10 a task has one at most per calendar: the key of a link is its connection and its task, derived and not stored (`calendarLinkId`). That step changes no record; a version that keeps one link per task opens such a file read-only. [The calendar sync cycle](#the-calendar-sync-cycle) writes them. A link (`CalendarLink` in `src/domain/types.ts`) names the task, the connection and the event, and keeps the version of the event last seen (`etag`), what the event said then (`base`) and a send still without an answer (`sent`). `src/domain/caldav/decision.ts` compares the task, its link and its event, and decides what a sync does. A damaged link is repaired or dropped with a notice, and a link whose task is gone stays, so that its event can still be deleted.

A replacement of all records (`replaceAll`: an import, a restore, **Keep mine**) and **Restore backup** after a damaged file clear `etag`, `base` and `sent` of the calendar links they bring in. The records can then be older than the calendar, and what a link knew would make the event look changed there. **Merge by ID** is the one replacement that keeps links: one that was here and stays is handed on as the very same record and keeps what it knew, so an event moved in the calendar since the last sync is not moved back; one that comes from the backup is cleared. An ordinary reload keeps all of them.

### Writing the file

A save writes a journal entry (`src/persistence/journal.ts`) to this device's journal in the plugin's backup folder, then writes the database text through `VaultDbFile` in `src/obsidian/gateways.ts`. A replacement of all records, and the first save on top of a loaded version, write this device's own full copy before the entry, so the entry always leads to a copy. A snapshot that fails after the file was written (or on open) is a `backup-error` event, not a `save-error`: the file is fine, and the next save tries the snapshot again. Its `vault.process` callback checks that the file still holds a revision this device read or wrote. If not, the store treats the text as an outside change.

### Changes from outside

The vault `modify` event of the database file reaches the open session, or the session still opening (`openingSession` in `src/main.ts`), whose store queues it after its open. `applyExternal` handles both a vault `modify` event and a failed compare-and-swap, and decides between ignore, reload and conflict copy by whether the incoming revision is our own, descends from ours or forks (`leavesOutEdits`, below); the session turns a conflict into the **Keep mine** and **Keep theirs** notice.

A state this device stands on is replaced only when the new one is certain to hold its edits, or once they are in a copy: every check (`checkLostRevision`) ends before the version is taken in, before a save can make the file this device's own and before the place in the journal moves. When a check fails, nothing is written and the next open or retry makes it again. A store whose `open` failed writes nothing on `close`.

Edits pending when the file turns damaged or newer-schema are written to a conflict copy at once (`unsavedCopy`); the next valid file is then a fork that announces that copy, and `close` points at it if no valid file came.

A copy that cannot be written stops the change: `takeExternal` leaves memory and the file as they are, raises a `save-error` and retries like a failed save. The tries leave one copy of the edits (`keptPending`): it is used again when it holds them all, else a new one is written under a name of its own before the older one is removed, never over it. A migrated or repaired version is loaded at once, but written only when a snapshot holds its text (`original`); until then the edits made in it are in the journal and this device's own copy.

### Backups on several devices

A sync tool can carry the backup folder, so `BackupStore` (`src/persistence/backups.ts`) splits it. `snapshots/` and `conflicts/` are one history for all devices, trimmed by whichever device saves. `devices/<deviceId>.…` is written and removed only by the device with that id: its journal and its bases, the 2 newest full copies its journal goes on from. A base is written before the shared snapshot, and older bases are removed only once the newest one holds what is in the database file. The files of an id no longer in use stay. The `journal.ndjson` of versions up to 0.6.0 is read, never written.

`recoverLatest` and `recoverRevision` look at everything in the folder. A state that holds the one this device stands on comes before a newer one that does not; of several that hold it the newest wins, whichever device wrote it, and one that goes on from another is newer whatever their clocks say. `checkLostRevision` looks for that state in the loaded file on open, when a readable file ends a read-only state, and when a file of another database arrives.

### Dropped edits

`leavesOutEdits` decides whether a version that arrives drops edits, on open and in `applyExternal`. The header names the last 50 revisions (`history`) and, per device id, the last revision that device wrote that the state holds (`deviceRevisions`, the 32 devices that saved last; only a save writes it).

An incoming history under 50 entries that lacks our revision, or one that holds an ancestor of it, is a fork. A fork with the same records drops nothing (`hasSameRecords`), for example when two devices each restored one backup. After more saves than that, `deviceRevisions` decides: a version that names this device's last own revision has every edit. When nothing tells, the version counts as one that drops edits: a notice too many is better than a silent loss.

After a notice the incoming version is the one this device knows (`goOnFrom`), so nothing is told twice. Version 0.6.0 drops the names when it saves, so after more than 50 of its saves a version can be told although nothing is missing.

### The journal

The last entry of this device's journal says where it stands (`standing`): its last save, or the version it went on from after a notice (`goOnFrom`, an entry with `own`, the last revision of this device in that version). Local storage can lose its last changes when the app is killed, so it is a hint only: it counts when the journal does not know the revision it names, which is so after a save with 0.6.0. An entry that cannot be written is tried again once the database file is written or when the file turns unreadable, and else kept and written with the next one (`appendJournal`), so the journal has no gap.

A save that also writes a full copy is logged too, and `trimJournal` keeps the last 200 entries without their edits. It does so only when a base holds everything in the journal, so a crash in between loses no edit.

The entry is written before the database file is. If that write keeps failing until the app is killed, the next open therefore finds the edits missing from the file and keeps them as a conflict copy. Every retry goes on from the attempt before it (`attempt`), which may have landed. The entry of `goOnFrom` also ends what the journal still has after the loaded version, since those edits are in a copy. When no full copy leads to the state that is missing, the notice names no copy.

### Read-only states

The store has two read-only states (`ReadOnlyState`): "damaged", in which `recoverLatest` shows what the backups hold, and "newer-schema". A newer schema opens read-only and is never written; a damaged file is kept as a conflict copy and only **Restore backup** writes it (`restoreRecovered`, which tells before it saves when the state shown lacks the one this device stands on).

`AppStore.run` refuses commands in both states, and the UI shows `ReadOnlyBanner` (`src/ui/Banners.tsx`). What a user sees of backups, snapshots and restoring is in [Back up and restore](../your-data.md#back-up-and-restore).

## The TickTick sync cycle

The session builds one `SyncService` (`src/app/SyncService.ts`) and one `TickTickScheduler` (`src/obsidian/tickTickScheduler.ts`). The scheduler decides when to sync; the engine decides what to change on each side. The timing is in its base class, `SyncScheduler` (`src/obsidian/syncScheduler.ts`), which knows nothing of TickTick: the pull at the start and every few minutes, the push 5 s after an edit, one sync at a time, the wait a server asks for, and a repeated failure told once. `CalendarScheduler` has the same base class. `TickTickScheduler` adds when the sync is set up, which edits matter, its texts, its warnings and the tasks that wait for a confirmation. `SyncService` runs one sync at a time and reads TickTick; its steps are in their own files: `PullApplier` (`src/app/syncPull.ts`) writes the pull, `Pusher` (`src/app/syncPush.ts`) sends Logwell's changes and `LinkBook` (`src/app/syncLinkBook.ts`) keeps the links, the `pendingDelete` marks and the creates waiting to be linked. What they share (labels, results and failures, the pull plan, link drafts, field hashes, TickTick's tags) is in `src/app/syncModel.ts`.

```mermaid
---
title: One TickTick sync
---
flowchart TD
  A[tickTickScheduler.ts] -->|starts| B[SyncService.sync]
  B -->|calls| C[SyncService.runSync]
  C -->|1. pulls through| D[tickTickInbox.ts InboxAliasApi]
  D -->|sends with| E[tickTickHttp.ts TickTickHttp]
  C -->|2. writes the pull with| F[syncPull.ts PullApplier]
  F -->|compares with| G[ticktick/mapping.ts]
  C -->|3. links what settled with| K[syncLinkBook.ts LinkBook]
  C -->|4. syncs notes with| I[syncNotes.ts SyncNotes]
  C -->|5. pushes with| J[syncPush.ts Pusher]
  J -->|sends through| D
  C -->|6. saves links with| K
```

The scheduler listens to `changed` and arms a delayed push only for edits that touch a linked list; the sync's own labels (`SYNC_OWN_LABELS`) never trigger one. The scheduler is the one queue of triggers: `SyncService.sync` called during a run returns that run and queues nothing. A trigger during a run runs once after it.

A sync pulls every linked list, then writes everything pulled as one command that is not undoable. A linked list whose TickTick list answers 404 is skipped with a `list-gone` failure (the session's notice offers Unlink); its tasks and links stay as they are, and the other lists sync.

Deleting a list (`CategoryService.delete`) removes its list link and its sections' links in the same command, and its tasks keep their links; the sync then also reads the project those task links name, for those tasks only, so they leave it like tasks moved out of a linked list (moved to the Inbox's project, or deleted in TickTick).

Each field compares as a hash from `src/domain/ticktick/mapping.ts` against the base stored in the `syncLinks` collection, so the engine knows which side changed.

The engine writes tasks through the `*In(tx, ...)` methods of `TaskService` and `SectionService`, so a pulled change obeys the same rules as an edit by hand. The pull command writes no links. A separate links command then links what the pull settled, before any push, so a failed push or a reload does not import them again.

Description notes run next (`src/app/syncNotes.ts`), then the push sends what differs, list by list. Last, `LinkBook.writeLinks` saves what TickTick confirmed, as its own command, even after a failed push.

A task TickTick created whose link could not be written (the database turned read-only), or whose create answer was lost, waits in `LinkBook.creates`, kept on this device per database through `TickTickPendingPort` (`LocalStorageTickTickPending` in `src/obsidian/tickTickPorts.ts`); the pull links it by TickTick's id or title, and it is forgotten only after the links command of step 3 has committed. When a sync runs, seen from the user's side, is in [When it syncs](../ticktick-sync.md#when-it-syncs).

## The calendar sync cycle

`CalendarSync` (`src/app/CalendarSync.ts`) is one sync of the tasks with one calendar on a CalDAV server. What to do for one task is decided in `src/domain/caldav/decision.ts`; the engine reads both sides, writes the decision and sends it.

```mermaid
---
title: One calendar sync
---
flowchart TD
  A[CalendarSync.sync] -->|1. lists the calendar, if it changed| B[CalDavApi]
  A -->|2. decides each task with| C[decision.ts decide]
  C -->|asks for an event, read with| B
  A -->|3. holds back events gone at once with| D[decision.ts goneAtOnce]
  A -->|4. writes tasks and links in one command| E[AppStore.run]
  A -->|5. saves, then sends one request after another| B
  B -->|6. answers, saved in groups| E
```

An event is named after its task (`eventName`), and the engine looks up only the names of its own tasks and links, so it never reads or changes anything else in the calendar. The list of the calendar is kept in memory with the version the calendar had before it; while that version stays, a sync with nothing to do is one request and one pass over the tasks. An event that is missing from the list counts as deleted only when the server says so for that event.

The task changes and the links go into one command, so a task never has a change its link does not know. A task or link that changed since it was decided is decided again inside that command. The link holds what is about to be sent (`sent`), and the database is saved before the first request, so after a crash the next sync knows its own writes from those of the user. When it cannot be saved, nothing is sent. Undo puts the tasks back and leaves the links.

Right before each request the engine looks at the task again. A task that changed, and an event the server says is another version (`changed`), are decided, written and sent once more at the end of the same sync, under a label of their own (`CALENDAR_LATE_LABEL`); what changes yet again waits for the next sync. After an answer the link takes what was sent, not what the task says by then. Answers are saved in groups of 25, and at the end however the sync ends.

| What fails | What happens |
| --- | --- |
| No answer, wrong or no password, or "wait" (`STOPS_ALL`) | The sync stops with one failure. What was done stays. |
| A request without an answer | `sent` stays, and the next sync finds out whether it arrived. |
| A request for several events | They are asked for one by one. One that cannot be read alone is left as it is on both sides, with a failure of its own, and the others go on. When a request asked for two or more and not one of them can be read, the sync stops. |
| One event refused | Its link goes back to what it knew before, the other events go on, and the next sync tries again. |
| The database cannot be saved before the requests (`not-saved`) | The sync stops before it sends anything. The links keep `sent`, as after a request without an answer. |
| The database closes or turns read-only, another database is loaded, or `stop()` | The request that is out is finished, its answer is stored if the database still takes it, and nothing more is sent. |

The engine reads and writes only the links of its own connection. A backup from before the calendar was connected again brings links of another one, and so does another database; they are left alone, and their tasks sync like any without a link.

Before the first link of a connection the database is backed up (`pre-sync`); when that fails, nothing is changed. When many events are gone at once, nothing is done for their tasks until the user chose: the sync returns them as `waiting` and keeps their ids on this device per database (`CalendarWaitingPort`), and the choice (`CalendarChoice`) is given to a later sync, for the tasks it names. The scheduler keeps it until a sync came to its end. `clear` clears their dates and `putBack` makes their events again, whatever their links knew: the first decides as if both sides had agreed on the task as it is now, the second as if nothing were known. A task whose event cannot be read goes on waiting.

The result names the failures, how much was sent, the commands that changed tasks, and what the user has to be told of each task (`CalendarTaskNote`), such as a value of the calendar that lost.

`DbSession` has one `CalendarHost` (`src/obsidian/calendarHost.ts`), which the settings, the command and the notices use. It has a `ConnectedCalendar` (`src/obsidian/connectedCalendar.ts`) for each connection in the settings, and none while no calendar is connected or on a phone or tablet, so nothing runs there. Each has a `CalendarScheduler` (`src/obsidian/calendarScheduler.ts`), and they share one queue, so their syncs run one after another. Calendars are never compared with each other: what the sync of one changes in a task is an edit to the others, which they send 5 s later. A scheduler has one engine until the user stops it; continuing makes a new one. `CalendarNotices` (`src/obsidian/calendarNotices.ts`) says what a sync did.

| What is kept | Where |
| --- | --- |
| The connections (each a random id, the service, the addresses, the user name and the name of the secret), the minutes for all of them | Plugin settings (`src/app/calendarConnection.ts`) |
| The password | Obsidian's secret storage |
| Whether this device syncs (`off`, `on`, or `paused` after the first sync was stopped), per connection id | Local storage per database (`src/obsidian/calendarPorts.ts`) |
| The tasks that wait for a choice, per connection id | Local storage per database (same file) |

Connecting (`connectFlow` in `src/obsidian/calendarFlow.ts`) asks before it changes anything: it finds the calendars of the user, shows what will be sent, makes the calendar, and only then the host stores the connection. A calendar that is connected already is refused. Disconnecting saves the settings first, then turns the switch off and removes the waiting ids and the links; when the settings cannot be saved, everything stays. Neither changes a task or an event. When the settings come from another device without a connection, `CalendarHost.follow` finds its switch on this device still set, turns it off and says once that the sync stopped.

## The AI app connection

The AI app connection is a server inside Logwell that speaks MCP (the protocol AI apps use to call tools). It answers only on this computer (loopback), is off by default and runs only on desktop. Requests travel through pure TypeScript modules in `src/app/integrations/` over the shared read layer (`AppStore`, `TaskIndex`, `src/app/views.ts`, `src/domain/`) and, for changes, the services. Only `src/obsidian/aiAppsServer.ts` touches Node's `http` module, and only via a guarded `require("http")` behind `Platform.isDesktop` while switched on. On phones and tablets, the settings page is hidden and the server is never loaded.

```mermaid
---
title: A request from an AI app
---
flowchart TD
  A[AI app] -->|sends HTTP to| C[aiAppsServer.ts]
  A -->|or talks stdio to| B[bridge/server/index.mjs]
  B -->|posts to| C
  C -->|checks the key with| D[keys.ts AccessKeyStore]
  C -->|then hands to| E[mcp.ts handleMcpRequest]
  E -->|records with| F[keys.ts ActivityLog]
  E -->|calls| G[tools.ts runTool]
  G -->|reads| H[TaskIndex, views.ts, domain]
  G -->|changes with| I[writeTools.ts]
  I -->|calls in one command| J[TaskService and the other services]
```

| Part | File | Responsibility |
| --- | --- | --- |
| Local HTTP transport and storage | `src/obsidian/aiAppsServer.ts` | Listens on `127.0.0.1:<port>` (`/mcp` only), enforces `Origin`, `Host`, method, content-type, 64 KB body limit, 16-connection cap, 10 s request timeout, Bearer auth and database-switch guards. Provides `LocalStorageAiAppsConfig` (`logwell-ai-apps`), `LocalStorageAiKeys` (`logwell-ai-keys-<dbId>`) and `LocalStorageAiActivity` (`logwell-ai-activity-<dbId>`). |
| Keys and activity | `src/app/integrations/keys.ts` | Generates `lwk_` keys, stores SHA-256 hashes only, verifies in constant time, resolves list and tag scope and records the latest 200 calls per database. |
| Protocol | `src/app/integrations/mcp.ts` | Pure Streamable HTTP JSON-RPC handler for MCP `2026-07-28` and `2025-11-25`, with tool listing, error shaping and activity recording. |
| Tool descriptions | `src/app/integrations/toolSchemas.ts` | The descriptions and input and output schemas of the nine tools, with the words and limits an input is checked against. |
| Input and answers | `src/app/integrations/toolInput.ts` | What every tool shares: its errors, checking input, finding a list, section, tag or task by ID or name among what the key may see, and fitting an answer into 32 KB. |
| Running a tool, read tools | `src/app/integrations/tools.ts` | Runs a tool by name when the key allows it. Holds `logwell_get_overview`, `logwell_find_tasks` and `logwell_get_task`: validation, size caps (32 KB response, 20 KB overview lists), paging and display labels over `TaskIndex`, `sidebarCounts` and domain selectors. |
| Tools that change | `src/app/integrations/writeTools.ts` | `logwell_create_tasks`, `logwell_update_tasks`, `logwell_set_tasks_done`, `logwell_organize`, `logwell_delete` and `logwell_undo`. A request is one `AppStore.run` with the key as its source: one Undo step, saved whole or not at all, with every wrong item named. The rules are those of the services. |
| Setup guides | `src/app/integrations/setup.ts` | Builds per-app setup instructions, copyable commands/JSON, extension filename/download URL and key list summaries. |
| Settings UI and dialogs | `src/obsidian/aiAppsSettings.ts`, `src/obsidian/aiAppsDialogs.ts`, `src/obsidian/SettingTab.ts` | Declarative **AI apps** settings page (after TickTick sync, hidden on mobile), lazy **Recent activity** sub-page, and modals for creating, viewing, replacing and revoking keys. |
| Plugin lifecycle | `src/main.ts` | Creates `CheckpointPlugin.aiApps`, starts it in `onLayoutReady` only when the stored switch is on, and disposes it in `onunload`. |
| Claude Desktop extension | `bridge/manifest.json`, `bridge/server/index.mjs` | Zero-dependency Node stdio-to-HTTP bridge packaged as `logwell-claude-desktop.mcpb`. Reads the key from `user_config` (marked sensitive so Claude Desktop treats it as a secret), connects only to `127.0.0.1` and never logs the key. |

Lifecycle: switching the toggle on saves `{ v: 1, on, port }` in device-local storage and calls `syncFromStorage()`, which opens the port immediately. Turning it off or unloading the plugin destroys tracked sockets and frees the port immediately. Failed starts (such as a port already in use) set state to `failed` and show one notice without retrying. Switching databases does not restart the server; keys, tasks and activity always follow the currently open database, and in-flight requests re-check both server state and database identity before running a tool.

## UI structure

`CheckpointView` (`src/obsidian/CheckpointView.ts`) draws one component tree under `AppRoot`.

`PinnedTasksView` (`src/obsidian/PinnedTasksView.ts`) is a second view, the panel of pinned tasks. It draws `src/ui/PinnedTasks.tsx`: the shared rows for the tasks whose IDs are kept in the plugin settings (`src/app/pins.ts`). It draws again on the `session` event, which a saved pin also sends.

- Shell: `src/ui/AppRoot.tsx` draws the shared sidebar (page icons, `Sidebar`, database footer), the bottom bar on phones and one panel per section (Tasks, Calendar, Focus, Habits, Matrix, Search, Data). `SectionId` is in `src/ui/host.ts`.
- Hidden sections: every section stays mounted and hidden when inactive, so it keeps its state. Changes of the app do not draw a hidden Calendar, Focus, Habits, Matrix or Search: `AppRoot` skips it until it is shown, and that drawing has everything of that moment. So an effect in one of them does not run for a change while it is hidden, and a ref or state set for a write must not wait for the drawing of that write. What a page listens for itself still draws it (the focus timer, `useFocus`; the minute of the Habits page, `useClockTime`). In a hidden Tasks section, which is drawn, heavy work waits until it is visible (`useActiveMemo` in `src/ui/hooks.ts`). `SectionRelay` (`src/ui/sectionRelay.ts`) delivers "show this section" from commands.
- Sections: one `<Name>Section.tsx` each, such as `src/ui/TasksSection.tsx`, with parts in folders (`src/ui/board/`, `calendar/`, `focus/`, `habits/`, `matrix/`, `quickadd/`). The Tasks section adds `Sidebar.tsx`, `TaskDetails.tsx` and `CompletedGroup.tsx`.
- Views: pure selectors build what a section shows: `buildList` (a view's open rows and its Completed group from one filtering of the view's candidate tasks from the task index), `buildBoard`, the calendar's `calendarTasks` and `unscheduledTasks`, the matrix's `menuTasks` and `globalSearch` in `src/app/views.ts`, over the rules in `src/domain/queries.ts`, which holds the shared date rules (`matchesTaskDate`, `isOverdue`).
- Rows: `src/ui/TaskList.tsx` and `src/ui/TaskRow.tsx` are the one row component, used by the Tasks, Calendar, Matrix and Search sections, by the task block (`src/ui/DashboardBlock.tsx`) and by the panel of pinned tasks. A listbox of them is `src/ui/TaskRows.tsx`, which `TaskList.tsx` and the matrix quadrants share. The meta pieces a row and a board card both draw (date, deadline, list, note, subtasks, "Not synced", focused time) come from `src/ui/rowMeta.tsx`, so a task shows the same marks in both. `TaskRow` and `board/BoardCard.tsx` are wrapped in `memoComponent` (`src/ui/rowMemo.ts`); a row that reads something extra must add it to its comparator, and to the task block's redraw test (`mayHaveChanged` and `sameDraw` in `src/obsidian/dashboardBlock.ts`, which compare the "Not synced" mark of the shown rows through `sameSyncMark`).
- Windowing: `src/ui/VirtualRows.tsx` draws a list, board column, matrix quadrant or picker in full up to `VIRTUAL_THRESHOLD` rows (`src/ui/virtual.ts`). Above it, only rows near the viewport are drawn, plus the focused or dragged row and the first and last row, which Tab reaches from outside the listbox (not on a side where the next listbox follows with no control in between). In a narrow pane the matrix quadrants show in full and the section scrolls, so they also name an `outerScroller`: the viewport is what shows in both. The space between rows must be a `row-gap` of the listbox, not a margin of the rows. Code that needs an undrawn row goes through `virtualHandle(box)`.
- Writes: shared helpers call the services and show the notice: `src/ui/actions.ts`, `repeatActions.ts`, `sectionActions.ts`, `habits/actions.ts`. Errors go to `host.error(err)`. Every edit of a task's date goes through `writeTask` (`actions.ts`), which for a repeating task asks `resolveMove` (`repeatActions.ts`) whether to move one date or all later ones too.
- Drag: `src/ui/drag.ts` is the one pointer gesture for lists, board, matrix and calendar. A drop ends in one service call, so it is one undo step.
- Styles: one `styles.css` at the repository root, with `--cp-*` tokens on `.cp-theme` derived from Obsidian's theme variables.

## Testing

All but e2e run in `npm test`.

- Unit and integration (`tests/domain`, `tests/parsing`, `tests/persistence`, `tests/app`, `tests/obsidian`, `tests/ui`): pure rules, the parser, the store, the services on a real store, the host classes over a fake vault and the components in a simulated DOM.
- Harnesses: `harness()` in `tests/persistence/fixtures.ts`, `appHarness()` in `tests/app/harness.ts`, the UI test kit in `tests/ui/app-helpers.tsx`, `tests/app/sync-harness.ts` over a fake TickTick, and `tests/app/calendar-harness.ts` over a fake calendar server.
- The UI test kit (`tests/ui/app-helpers.tsx`) is the one setup every `tests/ui` suite uses: the fake host `U1Host` (subclass it for extras), `mountApp(settings?, { harness, host })` for the whole app, `mountNode()` for one component, `mountQuickForm()` and `quickModel()` for Quick Add, the event helpers (`click`, `typeInto` and `fill`, `pressKey` and `keydown`, `pointer`, `dragTo`, `contextMenu`), `settle()` (also under fake timers), the DOM readers (`q`, `text`, `sidebarItem`, `tasksEl`, the tag tree rows), the accessibility checks (`strayAriaLabels`, `expectLabelsResolve`) and the store helpers (`taskOf`, `seedTasks`, `recordNotices`, `undoDepth`). What it mounts is unmounted after each test. `tests/ui/dom-setup.ts` (a vitest setup file) adds Obsidian's element methods (`empty`, `createEl`, `createDiv`, ...) for the `tests/ui` files. Feature parts stay in `calendar-helpers.tsx`, `matrix-helpers.tsx`, `board-helpers.tsx`, `habits-helpers.tsx`, `repeat-helpers.tsx`, `view-menu-helpers.ts` and `virtual-layout.ts`. `styles-helpers.ts` reads `styles.css` as text for the stylesheet tests (`css`, `cssSection`, `cssBlock`, `selectors`); the scoping and hygiene of every section are one table in `layout-styles.test.ts`.
- Schema fixtures: `tests/fixtures/schema-v*.cpbase` are frozen sample files that the migration tests load; a schema change adds one and never edits an old one.
- Perf (`tests/perf`, plus `tests/ui/performance.test.tsx` and `tests/ui/perf-*.test.tsx`): pass and query counts at large counts through the real code, times compared within one run (never against a fixed number of milliseconds), and render-pass counts that guard row memoization and windowing.
- Tools: the `tools` project holds the slow tests of the speed and duplicate-check tools, `tests/ui/limits-*.test.ts` and `tests/scripts/check-duplicates.test.ts`. The `limits` tests click through the whole app, so a change to a page can break them.
- Limits: `e2e-tests/limits/` measures open, save and render times in real Obsidian, one size step at a time. It runs locally and outside `npm run e2e`; see [performance.md](performance.md). `tests/limits/limits.test.ts` checks its generator and CSV helpers.
- End to end (`e2e-tests/specs/**/*.e2e.ts`): the plugin bundle in a sandboxed, pinned Obsidian against a copy of `test-vault/`. A spec here checks only what needs real Obsidian: Live Preview and the task block, vault events, Obsidian's commands, menus, modals, suggester and key scopes, notices, and real layout, pointer drags and scrolling. Anything a simulated DOM can check goes in `tests/ui` instead, so it runs in `npm test`.
  - Sharing Obsidian: `e2e-tests/spec-groups.ts` groups related specs into inner arrays in `wdio.conf.mts` so they share one Obsidian instance while `persistence.e2e.ts`, `perf-virtual.e2e.ts` and `ai-apps.e2e.ts` stay standalone; ungrouped files (including in subfolders) still run on their own, and `tests/e2e-specs.test.ts` checks that every spec on disk is listed once.
  - Database resets: `freshDatabase()` in `e2e-tests/helpers.ts` resets shared Obsidian and plugin state (modals, menus, pointer actions, clock, focus timer, device-local storage, settings, open tabs, inline width, theme and window size) and resets the vault copy by default. Vault-clean specs use `databaseOnlyReset()` at file scope so only the file's first test resets the vault copy and later tests pass `{ vault: false }` to reset only the database.

Commands:

```
npm run typecheck    # the source and the e2e project
npm run lint
npm run check:duplicates # code in src/ that repeats what another place owns; -- --since origin/main also lists what is new
npm run test:changed # quick check while working: affected unit tests since origin/main plus text-reading tests;
                     # the tool tests only when a file of those tools, the test settings or the packages changed
npm test             # full unit + tools + perf run before a pull request and on GitHub
npm run e2e          # builds first; local only
```

## Where to start for common changes

| Change | Files to open |
| --- | --- |
| A task field | `src/domain/types.ts`, `src/persistence/schema.ts` (key order, default), `src/persistence/validate.ts`, `src/app/TaskService.ts` (`TaskInput`, `TaskPatch`), `src/ui/TaskDetails.tsx`, `src/ui/TaskProperties.tsx` (the property lines) |
| The file format | `src/persistence/schema.ts` (`CURRENT_SCHEMA_VERSION`), `migrations.ts`, `validate.ts`, a frozen fixture in `tests/fixtures/` |
| A service command | the matching `src/app/*Service.ts`: `store.run` with an exported label, returning `WriteResult` when the UI offers Undo |
| What a calendar sync does with a task and its event | `src/domain/caldav/decision.ts` (what is decided), `src/domain/caldav/event.ts` (the event text), `src/app/CalendarSync.ts` (reading, writing and sending) |
| What the user sees of the calendar sync | `src/obsidian/calendarSettings.ts` (the settings and the status), `calendarDialogs.ts`, `calendarNotices.ts` |
| A setting | `src/app/settings.ts` (`DEFAULT_SETTINGS`, `sanitizeSettings`), `getSettingDefinitions()` in `src/obsidian/SettingTab.ts`, `SettingsPort` in `src/app/ports.ts` if a service reads it |
| A command | `registerCommands()` in `src/main.ts` |
| A Tasks view rule | `src/domain/queries.ts`, `src/app/views.ts`, `src/ui/TasksSection.tsx` |
| A rail section | `SectionId` in `src/ui/host.ts`, `SECTIONS` in `src/ui/AppRoot.tsx`, a `<Name>Section.tsx` |
| A Quick Add token | `src/parsing/tokens.ts`, `parse.ts`, `src/ui/quickadd/QuickAddModel.ts` |
| A task block filter | `src/parsing/blockQuery.ts`, `compileBlockQuery` in `src/domain/blockQuery.ts`, `src/app/blockView.ts` |
| A synced field | `src/domain/ticktick/mapping.ts`, `src/app/syncPull.ts` (pull), `src/app/syncPush.ts` (push) |
| The AI app connection | `src/app/integrations/` (`keys.ts`, `tools.ts`, `writeTools.ts`, `toolInput.ts`, `toolSchemas.ts`, `mcp.ts`, `setup.ts`), `src/obsidian/aiAppsServer.ts`, `src/obsidian/aiAppsSettings.ts`, `src/obsidian/aiAppsDialogs.ts`, `bridge/` |
| Device-local state | a port in `src/app/ports.ts`, a local storage class in `src/obsidian/`, wired in `src/obsidian/session.ts` |

## Glossary

- Command: one write through `store.run`, saved once and undone as a whole.
- Label: the name a command runs under, shown in its Undo notice and used by `undoFor` to find the write a notice was shown for.
- Store: `AppStore` (`src/app/store.ts`) for state, queue and Undo, over `CpbaseStore` (`src/persistence/CpbaseStore.ts`) for the file.
- Session: a `DbSession`, the one open database with its store, services and sync.
- Tx: the copy-on-write transaction a command reads and writes through.
- Change list: the `changes` on a `changed` event, each record a command or an undo wrote, before and after.
- Port: an interface a lower layer declares and `src/obsidian` implements, such as `NotePort` or `DbFile`.
- UiHost: the only door from components to Obsidian, implemented by `ViewHost` in `src/obsidian/host.ts`.
- Query context: the day, display zone, number of upcoming days and week start a view reads, from `CheckpointApp.queryContext()`.
- Occurrence: one date of a repeating task. The task holds a `repeat` (an RRULE and `start`, the date of the rule it stands for) and is on one date, `scheduled`. Completing it leaves a completed task with `repeatOf`; skipping leaves nothing.
- List entry: a task placed in a view with its depth and, for a subtask shown without its parent, the parent's title (`ListEntry` in `src/domain/queries.ts`).
- Lingering: the short hold that keeps a just-completed row in place for its animation (`src/ui/useLingering.ts`).
- Windowing: drawing only the rows near the viewport in a long list (`src/ui/VirtualRows.tsx`).
- Revision: the id each save writes in the file header, with the last 50 in `history`.
- Compare-and-swap: a write that goes ahead only if the file still holds the revision this device expects.
- Journal: the changes a device saved since its newest base (`devices/<deviceId>.journal.ndjson`), replayed only in recovery. Its last entry says where the device stands.
- Base: a full copy that one device keeps for itself, for its journal to go on from.
- Snapshot: a full copy of the database in the plugin's backup folder, taken on a schedule or before a risky action.
- Conflict copy: a version that lost a fork or could not be read, kept under `conflicts/` for the user to choose.
- Read-only state: "damaged" or "newer-schema", in which the store refuses every command.
- Sync link: a record in `syncLinks` that pairs a Logwell list, section or task with its TickTick copy and holds the field hashes.
- Calendar link: a record in `calendarLinks` that names the calendar event of a task and holds what the event last said.
- Link mode: how a linked task takes part in the sync: `sync`, `excluded` while either copy repeats, or `localOnly` after Keep.
- Device-local state: data kept in the vault's local storage per device and database, never in the file. It is keyed by the database's id as the store holds it at each read and save, so it follows a reload that changes the id; the focus timer and the rename queue go through `storableDbId` and store nothing under the placeholder of an unknown damaged database.
