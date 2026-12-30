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

- (#324) Quick Add reads the end of more periods as a deadline: `end of next week`, `end of next month`, `end of the year`, `end of March`, `end of March 2027`, `end of tomorrow`, `end of Friday`, also after `the`, `this`, `at` and the words for a deadline, as in `by the end of the month`. A month by its name is the next time that month ends.
- (#324) Quick Add reads `last day of ...` as a date: `last day of March`, `last day of next month`, `on the last day of the week`. After `by` and the other words for a deadline it is a deadline. `last day of the month` stays a monthly repeat, and `by the last day of the month` is a deadline on this month's last day.

## Changed

- (#324) `end of week` in Quick Add means the last day of your week, by the **Week starts on** setting: Sunday when your week starts on Monday. It was Friday before. A weekday next to it names the day: `Friday end of week` is due Friday, where it was scheduled for Friday before.
- (#324) In Quick Add, "end of ..." in the middle or at the start of what you type stays in the title, as in `End of month report`, and is offered with "Use as date?". It counts at the end of what you type, or right before a time, a list, a tag, a priority, a duration or punctuation. After `by` and the other words for a deadline it still counts anywhere, as in `Send it by end of month to Anna`, and so do `EOD` and `end of day`.
- (#324) A day with `'s` stays in the title in Quick Add, and the date is offered with "Use as date?": `Send Friday's report`, `Read today's news`. Before, `Send Friday's report` was scheduled for Friday with the title "Send 's report". A repeat reads such a day as before.
- (#324) Quick Add no longer sets a date before today. `Report yesterday`, `Report Oct 5 2025` and `Report by yesterday` keep their words in the title, and the date is offered with "Use as date?", as `last Friday` was before. A repeat may still start before today, and the date field of a task still takes any date.
- (#349) A repeat from another time zone now names that zone wherever your time zone shows another time: "Every Monday, 23:00 New York time" in the details, "every Mon at 23:00 New York time" on the repeat icon, in the question about a moved date and in notices.

## Fixed

- (#37) Fixed a task planned in the hour that happens twice when the clocks go back sometimes counting as the second of the two. It is now always the first, as the notice says.
- (#37) Fixed a title of more than 500 characters sometimes ending in half an emoji. It is now cut before that emoji.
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
- (#324) Fixed Quick Add scheduling `last day of March`, `last day of school` and other texts with "last day" for yesterday. A period's last day is that day, and any other "last day" stays in the title.
- (#324) Fixed Quick Add reading `end of March at 5pm` as March 1 at 17:00 and leaving "end of" in the title. It is a deadline on March 31 at 17:00.
- (#324) Fixed Quick Add taking a date out of "end of ...", "start of ..." and "first day of ..." when it does not read the whole phrase, as in `end of weekend`, `end of last week` or `start of next week`. The words stay in the title, and the date is only offered, never one that is over.
- (#324) Fixed Quick Add scheduling `Budget to end of month` for the month's last day and leaving "to" in the title, also after `through`, `from` and `starting`. On a task that does not repeat the words stay in the title, and the date is offered as a deadline.
- (#324) Fixed Quick Add asking which day you mean for `Friday EOD`, and reading `tomorrow EOD` as scheduled tomorrow and due today. A day next to `EOD` or `end of day`, before or after it and with or without a comma, is the deadline on that day: `by Friday, end of day` and `EOD, Friday` are due Friday. A time next to `EOD` goes with that day, as in `5pm EOD Friday`.
- (#324) Fixed Quick Add leaving "at" in the title of `Report at EOD` and "16" in the title of `Report on Fri 16`.
- (#324) Fixed Quick Add reading a number of four digits next to a date as a year such as 1200 or 2500. `Pay rent Oct 31 1200` is on the next October 31 with the title "Pay rent 1200". Only 2000 to 2099 are years.
- (#324) Fixed Quick Add reading a number next to "end of ..." or `EOD` as an hour. `Pay invoice 23 end of month` is now due that day, with the title "Pay invoice 23".
- (#324) Fixed Quick Add reading `day after tomorrow` as tomorrow and leaving "day after" in the title. It is the day after tomorrow, with or without `the`.
- (#324) Fixed Quick Add reading `next week Friday` as this week's Friday and leaving "next week" in the title. It is the Friday of next week, as `Friday next week` is.
- (#324) Fixed Quick Add leaving "of month" or "of the month" in the title of `every month on the last day of month` and `every month on the last day of the month`, and not reading `every month last day of the month`. The whole phrase is the repeat.
- (#349) Fixed the repeat picker in the task details naming the wrong day for a task from another time zone, so that every pick moved the task a day. A repeat already on the wrong day is not corrected: move the task to the right day and pick the repeat again.
- (#349) Fixed **Duplicate** of an overdue repeating task from another time zone. The copy could be overdue from the start, or start a day late.
- (#349) Fixed a change of the repeat of a task from another time zone applying a day off. It could add a missed date for yesterday, or leave out the date of today.
- (#349) Fixed moving a repeating task from another time zone, or giving it a new time, with **This and all later dates**. It could land a day off, move other weekdays, or be refused with a wrong reason.
- (#349) Fixed the next date of a repeat that counts from completion coming a day late or early for a task from another time zone. It now counts from the day in the task's own zone.

## Security
