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

- Logwell can now be installed on phones and tablets. This is new, and the pages are still made for a larger screen. Let your vault finish syncing before you switch devices.

## Changed

- (#228) Logwell now refuses a change that would leave a task, section or tag pointing at something that no longer exists. That change is not saved, and a notice says why.
- (#250) Backups now have simple limits: the newest 10 snapshots, the newest 7 daily snapshots and the 10 conflict copies you handled last. Older snapshots are removed after you update, and older handled copies the next time you handle one. A conflict copy that waits for your choice is never removed.

## Fixed

- (#250) Fixed **Keep mine** leaving the old tasks on screen when the conflict copy could not be moved, for example because another program held the file.
- (#248) Fixed Obsidian waiting for Logwell on every close; it now closes at once when everything is saved.

## Security
