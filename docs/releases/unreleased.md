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

- (#13) You can now move one date of a repeating task. When you change its date, Logwell asks whether to move only this date or this and all later dates.
- (#13) In the details of a repeating task, **Move…** moves the day you see, and **Move back** returns it. A moved date shows an arrow and where it was, such as "Moved from Thu, Dec 31".
- (#13) You can drag the current and coming dates of a repeating task in the calendar.
- (#282) Added an optional [AI app connection](https://github.com/MHElnour/logwell/blob/main/docs/ai-apps.md) so AI apps on your computer can read your tasks while Obsidian is open. It is off by default and for desktop computers only.

## Changed

- (#268) Quick Add now uses the signs Obsidian uses: `#` adds a tag and `@` picks a list. `Buy groceries tomorrow @Home #errands` goes to the list Home with the tag "errands". Your tasks, lists, tags and task blocks do not change. `@` is only for lists now, so type a time as `at 4pm` instead of `@4pm`.
- (#247) A finished task's checkbox is filled with the accent color instead of gray.
- (#247) The details of a task end with **Start focus** and **Delete**. The time focused is shown below the subtasks, and you change the list in the **List** field.
- (#13) The database is upgraded when you open it, after a backup. An older Logwell on another device opens it read-only until you update it there.
- (#247) Refined colors, spacing, and typography for a calmer, more compact look in light and dark themes.
- (#247) Replaced the icon rail with one compact sidebar shared across all pages, with the database file name and Data button at the bottom and a bottom bar on phones.
- (#247) A deadline now shows a small alarm clock instead of an hourglass, a planned duration a timer instead of a clock, and a repeating task a circular arrow.
- (#247) Calmer task rows across lists, search, matrix and trash, one shared List/Board and Week/Month switch, and a single-row calendar header on medium windows.
- (#247) The Habits block in Today is now a compact strip of pills, with done habits staying in place in green so you can uncheck them there.
- (#247) The task details are a calmer, narrower side panel, full width on phones. Date, repeat, deadline, duration, list and matrix are one line each in a bordered card, each subtask has its own box, and a click on a line opens a small window to change it without moving the rest. Tags are picked or created in such a window too. In the window of a date you pick a day, choose Today, Tomorrow, Next week or Tonight, or type it, such as "Friday 6pm".
- (#247) A new editor for custom repeats, the same in the task details and Quick Add. It shows the repeat in words and its next dates before you save, says what is missing, and lets you type or pick the end date.
- (#247) You can always turn on **Count from when I complete it** for a custom repeat. Picking a weekday or a day of the month turns it off again.
- (#247) The **Repeat** line in the task details is shorter, such as "Weekly · Mon, Thu · ends Mar 31". The time is on the **Scheduled** line.
- (#247) Quick Add now puts the input and its chips in one card, uses smaller, quieter chips, and shows **All fields** as one list of lines instead of a grid. Its date and options popovers match the quieter look of the task details, open at the top, and scroll only when the window is too short.
- (#247) The Board and the Eisenhower matrix have a calmer look. A Board card shows its tags and marks under the title, with the list and the date on one line at the bottom. Its subtasks always show, and all checkboxes line up. Board columns are a little narrower, and each quadrant shows how many open tasks it has.
- (#247) The number of finished subtasks now reads "1/3 subtasks" instead of an icon.
- (#247) The Calendar now uses neutral cards with a colored left edge (orange for deadlines, red when past or missed), a one-line day header with today in the accent, and quiet bordered header buttons.
- (#247) The Focus page now shows a title with today's focused time, a task card with planned and focused time, a ring that empties as the round runs, plain action buttons, a four-column settings card, and neutral overview and record cards on a side panel.
- (#247) The Habits page now uses a single-row header with a bordered **New habit** button, bordered cards for the week strip and each habit, smaller controls, and a side detail panel with bordered cards for stats, the month calendar and check-ins.
- (#247) **Search** now uses a full-width search box with the notes toggle and filter button on one row below it, and quiet rows with colored icons for matching lists and habits. **Data** now groups Backup and export, Conflicts and Backups in bordered cards with a single-column layout on narrow panes. **Trash** rows now show bordered action buttons at the right.
- (#247) Task blocks in notes now use a bordered card with plain dot-separated filters in the header. A block with an error shows only a red-edged message box with **Open in Logwell** instead of an empty header line.
- (#247) Dialogs (new list, tag, habit, questions, create database, import preview and TickTick sync) now use consistent labels, fields, color swatches and buttons in your chosen accent, with destructive actions shown in red. In the habit dialog, **Time of day** matches the inline switches used elsewhere in the app, the Period text is no longer clipped, and the reminder time field matches the other fields. Banners use colored left edges, the **Undo** button in notices is bordered, empty states are smaller and calmer, and the Matrix header stays on one row on narrow screens.
- (#268) In the sidebar, tags now have a colored `#` in place of the dot, line up with your lists, and show child tags under their parent with a thin line. Click the `#` of a parent to fold its children.

## Fixed

- (#13) Fixed a repeat on picked weekdays, such as every Monday, skipping the day you moved it to. Moved from Monday to Wednesday, it now falls on that Wednesday and repeats every Wednesday. A repeat on a day of the month now moves to the new day too.
- (#13) Fixed the days you already completed changing their time when you changed the time, the day or the repeat of a task, or set the repeat to **Never**. They keep the day and time they had.
- (#13) Fixed a repeating task landing on another day when you moved it to a day you already completed or skipped. Logwell now says that the day is taken.
- (#247) Fixed Quick Add naming the wrong weekday or day for a repeat you pick, when the dates you typed only apply without a repeat. `Gym Oct 20 until Dec 1` with **Weekly** said "every Tue" but repeated from today.
- (#303) Fixed the number beside a list's title counting finished subtasks. It now matches the number in the sidebar.
- (#304) Fixed the Completed page hiding most completed tasks in a closed group when a repeating task had a finished day. It is one list again, newest first.
- (#305) Fixed a check-in date breaking into two lines in the habit details.

## Security
