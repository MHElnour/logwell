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

## Changed

- (#264) A repeating task no longer waits for a date you missed. When the next date arrives, the task moves to it: a daily task always shows today, and a weekly one stays overdue only until its next day. The calendar shows the earlier dates as missed, and "After N times" counts them. A repeat that counts from completion works as before.
- (#264) Completing a late repeating task no longer records the dates you missed as skipped.
- (#264) Reopening an earlier day of a repeating task shows it again once today is done. A day the repeat no longer falls on cannot be reopened.
- (#264) Changing only the time of a repeating task no longer restarts the repeat: the new time applies from the current date on, and "After N times" keeps counting from the first date.
- (#264) Completing or skipping a repeating task always acts on the date its row shows, even just after midnight.

## Fixed

- (#83) Fixed the calendar showing a task twice on a day that is both its date and its deadline. It now shows once, with the hourglass, and counts once.
- (#261) Fixed Obsidian's bottom bar covering the end of every page on a phone.
- (#261) Fixed **Import backup** on the Data page running off the edge of a narrow screen.

## Security
