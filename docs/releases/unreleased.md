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

- (#349) A repeat whose time is from another time zone now names that zone wherever your time zone shows the time as another one: the **Repeat** line of the details says "Every Monday, 23:00 New York time", and the repeat icon, the question about a moved date and the notices say "every Mon at 23:00 New York time".

## Fixed

- (#37) Fixed a task planned in the hour that happens twice when the clocks go back sometimes counting as the second of the two. It is now always the first, as the notice says.
- (#348) Fixed changes that could go missing without a notice when another version of the database arrived, that version had to be upgraded or repaired, and the conflict copy of your changes could not be written at that moment. Logwell now leaves the file as it is and looks for your changes again at the next start.
- (#348) Fixed changes that could go missing without a notice when the database file was replaced by another database you had used before, an older version of it, and their conflict copy could not be written at that moment. Logwell now tries again before it loads that file.
- (#348) Fixed changes that could go missing without a notice after Obsidian was closed by force, or the disk was full, at the moment Logwell tidied its log of saved changes.
- (#348) Fixed a missing notice about a change that was not saved yet when the database file became damaged or was replaced by one from a newer version of Logwell. When Obsidian was closed by force after that, the conflict copy of the change was never mentioned. The next start now tells you about it.
- (#348) Fixed moved dates of repeating tasks that could go missing without a notice when a device with an older version of Logwell saved the database while Logwell was closed here. They are now kept as a conflict copy, as they already were while Logwell was open. **Restore backup** does the same when the backup it writes is from such a device.
- (#348) **Restore backup** now tells you before it saves when the backup lacks your last changes, so the notice also comes when Obsidian is closed by force right after. When the file was replaced by a sound one meanwhile, that one is loaded and stays as it is.
- (#348) Fixed the message "Could not save the database" coming back every few seconds while a damaged file was open that Logwell had no backups for.
- (#348) Fixed a conflict copy and a notice about changes when the other version had exactly the same tasks, for example after **Restore backup** on two devices.
- (#348) Fixed a change that could not be saved when Obsidian quit and was never mentioned again. Its notice went away with the window, so the next start now tells you about it and leads to the same conflict copy.
- (#348) Fixed **Restore backup** saying that changes are missing although the backup had them, after another device had saved the database more than 50 times with version 0.6.0.
- (#348) Fixed the message that no backup of missing changes was found when the newest backups were damaged or gone but older ones still had most of the changes. They are now restored as a conflict copy, and the notice says that some may be missing from it.
- (#348) Fixed moved dates of repeating tasks that could go missing without a notice when a device with version 0.5.0 saved the database and the backups here were damaged or gone. The dates that the log of saved changes still has are now restored as a conflict copy.
- (#348) Fixed the notice about missing changes saying that no backup was found although earlier ones were there. It now says that no complete copy was found, and **Open Data page** leads to the earlier backups.
- (#348) Fixed the last saved change missing from what Logwell restores when the backups could not be written at that save, the database file became damaged after it, and Obsidian was then closed by force.
- (#348) Fixed changes that could go missing without a notice after Obsidian was closed by force, when Logwell's log of saved changes was gone or could not be written at the last save. The next start now finds them in the backups and keeps them as a conflict copy.
- (#348) Fixed a conflict copy and a notice about changes when this device had only upgraded the database file, and a device with version 0.5.0 went on from the file as it was before.
- (#351) Fixed the text of the **Upcoming days** setting, which said that the list starts today. It starts tomorrow.
- (#351) The button that moves tasks to the Trash after a TickTick sync is now spelled **Move to trash**, as in the task's delete question.
- (#351) Fixed the keyboard focus getting lost when you remove the note link under **All fields** in Quick Add. It now goes to **Link existing note**.
- (#351) Fixed the keyboard focus getting lost in the task details after you link a note or choose **Unlink**. It now goes to **Change** or **Link existing note**.
- (#349) Fixed **Weekly**, **Monthly** and **Yearly** in the repeat picker of the task details naming the wrong day for a task whose time is from another time zone, so that every pick moved the task a day. They now name the weekday and the day the time has in its own zone, and the task stays where it is. A repeat that this already put on the wrong day is not corrected: move the task to the right day and pick the repeat again.
- (#349) Fixed **Duplicate** of an overdue repeating task whose time is from another time zone: the copy could be overdue from the start, or start a day late. It now starts on the first date that shows today or later.
- (#349) Fixed a change of the repeat of a task whose time is from another time zone applying a day off: it could add a missed date for yesterday, or leave out the date of today. The change now applies from the date that shows today.
- (#349) Fixed a new time for a repeating task whose time is from another time zone. Entered on the day the task shows, with **This and all later dates**, it was refused with "That date is already completed or skipped." or moved the repeat to another day. Now only the time changes. The repeat keeps its own time zone when it is on another day there than in yours and the new time leaves it on that day. When it is on the same day in both, the repeat is then in your time zone.
- (#349) Fixed moving a repeating task on several weekdays whose time is from another time zone: with **This and all later dates**, a weekday that should stay moved a day. The weekdays that stay now stay on the days they show. In a repeat every second week or more, a weekday that shows in another week than its own can still be a day off.
- (#349) Fixed a repeating task whose time is from another time zone landing on the wrong day when you moved it by one day with **This and all later dates**: it could stay a day early, or show a day you had already completed as the next one. It is now on the day you chose. A move back onto the day of the date before it is now refused, as for every other repeat, and a free day after that date is no longer refused. One exception stays, with its reason: a day whose number is already completed or skipped in the repeat's own time zone cannot take every later date.
- (#349) Fixed the next date of a repeat that counts from completion coming a day late or early for a task whose time is from another time zone, when you completed it in the hours where the two zones are on different days. It now counts from the day in the task's own time zone, also when you turn on **Count from when I complete it** for a repeat that has a completed date.
- (#349) Fixed the reason given when a new time, or no time, for a repeating task whose time is from another time zone cannot go to **This and all later dates** because, in the repeat's own time zone, it is on the day of the date before it. It said "That date is already completed or skipped." about the day the task shows. It now names the zone and the day, for example "In Berlin time this is on Oct 6, which is already completed or skipped." or, when you clear the time, "In Berlin time the date before it is on Oct 6, which is already completed or skipped." **Only this date** still works.

## Security
