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

## Fixed

- (#315) Fixed changes that could be lost when several devices share the `.obsidian` folder, for example through Git or a sync tool. Each device now keeps its own latest backups, which no other device overwrites or deletes, and uses them to restore changes that another version of the database replaced.
- (#315) Fixed saved changes being dropped without a notice when the database file is put back to an older version while Logwell is open. The newer version is now kept as a conflict copy.
- (#315) Fixed changes being dropped without a notice when another device that had not seen them saved the database more than 50 times. They are now kept as a conflict copy, whatever kind of change they are.
- (#315) Fixed changes being lost when the database file could not be written and Obsidian was then closed by force. The next start keeps them as a conflict copy.
- (#315) Fixed saved changes being dropped without a notice when Obsidian was closed by force right after the save, and another version of the database then arrived. They are now kept as a conflict copy.
- (#332) Fixed a change that could be lost when you made it at the very moment the database file turned out to be damaged, was written by a newer version, or was replaced by another version. It is now in the conflict copy with your other changes.
- (#332) Fixed changes being lost when Logwell kept them as a conflict copy because it could not save them while Obsidian was closing, you stayed in Obsidian and handled that copy, and closing could not save them again. They are now kept in a new conflict copy.
- (#332) Fixed Logwell saying nothing and not trying again when it could not keep a copy of your changes, or of a damaged database file, for example because the disk was full. A notice now tells you, and Logwell tries again until the copy is written. Until then it does not touch the database file.
- (#332) Fixed a change made while Obsidian was closing being lost, or being kept as a conflict copy instead of being saved.

## Security
