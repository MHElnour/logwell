# Unreleased

<!--
Changes that are not released yet. `npm version` moves the entries into docs/releases/<version>.md and puts this
template back.

Rules
- Every change a user can notice adds a line in the commit that makes it. Tests, refactors and documentation of
  internals are not user-visible: no line.
- Put the line under one of the sections below, and delete nothing: empty sections are fine.
- A patch release (0.x.Y) may contain only Fixed and Security. Added and Changed need a minor release.
- Credit the reporter and name the issue when a change comes from a GitHub issue:
  - (#12) Fixed the calendar showing a task twice on the day it repeats. Thanks to @user for reporting.
- A change that does not come from an issue has no number and no thanks.
- Write for someone who uses the plugin: what they see now, not how the code changed.

Sections: Added, Changed, Fixed, Security (Removed is also accepted, for a minor release).
-->

## Added

- (#37) Calendar sync (beta), on computers: your scheduled tasks show in iCloud, Nextcloud or another CalDAV calendar, and moving, renaming or deleting an event there changes the task.
- (#324) Quick Add reads more dates and deadlines, such as `by the end of the month` and `last day of March`.

## Changed

- (#37) The first start makes a **Before upgrade** backup, then upgrades your database once.
- (#37) Update Logwell on all your devices. A device still on 0.7.0 opens the upgraded database read-only until you do.
- The upgrade converts repeating tasks, also those in the Trash. Each completed date becomes a completed task with its time and note. An ended or stopped repeat becomes a completed task without a date.
- Not carried over: skipped dates, note links of days you did not complete (the current day keeps its link) and coming dates you had moved on their own. The notes stay in your vault, and the **Before upgrade** backup has everything.
- Importing an older backup converts its repeating tasks the same way. The preview lists what is left out.
- **Export CSV** no longer writes `occurrences.csv`. Completed dates are now in `tasks.csv`.
- A repeating task is now a normal task with a repeat. Completing it leaves a completed task and moves on to the next date. The **This day** view is gone.
- There are no missed dates any more. An open repeating task stays on its date as overdue and no longer completes itself at its end date.
- You can move only the date a repeating task is on, alone or with all later dates. Coming dates in the calendar are a preview that you cannot drag.
- Completed dates of a repeating task show in the calendar only with **Show completed** on. Deleting the task keeps them in **Completed**.
- Reopening a completed date gives a normal task beside the repeating one. A stopped or ended repeat reopens as a normal task.
- A repeating task's note link now belongs to its current date: completing takes it along, skipping removes it. **Create description note** now works on repeating tasks.
- (#364) Task rows and board cards now show their details the same way: the list, tags and **Urgent** / **Important** on one line, then the deadline, subtasks, time and other marks on another. At most three tags show, then **+N**. In a narrow pane or column the date moves under the title.
- Lists and the Trash now separate tasks with a fine line and a soft shadow. A task with only a title sits in the middle of its row.
- (#324) In Quick Add, `end of week` is now the last day of your week, as set in **Week starts on**. It was Friday before.
- (#324) Quick Add no longer sets a date before today. In `Report yesterday`, the word stays in the title and the date is offered with "Use as date?".
- (#324) Quick Add now offers a date without setting it for text like `End of month report` or `Send Friday's report`.
- **Change icon** and **Choose icon** now have **Search icons**.
- Discarding an interrupted focus timer now happens at once, with **Undo**. **Finish and save** is now **Finish**.
- **More task actions** no longer has **Urgent**, **Important** and **Delete**. Use **Matrix** and the **Delete** button.

## Fixed

- (#348) Fixed several cases where changes could go missing without a notice, or a message about saving was wrong or kept returning.
- (#349) Fixed several cases where a repeating task from another time zone landed a day off. If a repeat is already on the wrong day, move the task and pick the repeat again.
- (#324) Fixed several cases where Quick Add misread dates, such as `day after tomorrow` as tomorrow.
- (#351) Fixed the keyboard focus getting lost when you link a note or remove a note link.
- Fixed completing or skipping the last date of a repeating task unchecking its subtasks.

## Security
