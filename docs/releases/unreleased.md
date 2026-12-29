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

- (#341) Logwell stays much smoother while TickTick sync brings in many changes, also when you have thousands of tasks.
- (#339) When more than four tasks overlap in the week view of the calendar, it now draws three of them and a "+k" button for the rest. In narrow days, as in a small window, that starts with three tasks: one is drawn, so that its title has more room. Click the button for a list of all tasks of that hour, and click one to open it. The week also opens much faster when you have thousands of tasks.
- (#335) The Eisenhower matrix opens and scrolls much faster when you have thousands of tasks.
- (#335) Search keeps up with your typing when thousands of tasks match.
- (#4) On the Focus page you now search for the task to focus on: click the **Focus on** card and type part of its title. Each task shows its list, and a subtask its parent. The page also opens much faster when you have thousands of tasks.
- (#4) Holding Ctrl+Z (Cmd+Z on Mac) now undoes only one change. Press it again to undo the one before.

## Fixed

- (#341) Fixed the title field in the task details losing what you typed while the title before it was still being saved. Putting the old title back in that moment now works too.
- (#336) Fixed Quick Add taking the focus out of the title when you clicked back into it right after picking a note or another value, so that Enter did not save the task. The month and the repeat options, there and in the task details, no longer take the focus back either when you click or type elsewhere right after they open.
- (#335) Fixed Tab and Shift+Tab stopping in the middle of a long list, board column or matrix quadrant when you came from outside it. They now reach its first and its last task.
- (#335) Fixed tasks jumping under you when you had scrolled a list or a matrix quadrant and it went from 151 tasks to 150, or back.
- (#335) Fixed a scrolled list, board column or matrix quadrant moving under you when a sync or another change added or removed tasks above the ones you were looking at, or when a task in a long list got a second line.
- (#335) Fixed a card moving out of sight or losing the keyboard focus when you moved it up or down a long board column with Alt+Up or Alt+Down. The column now scrolls along with it.
- (#335) Fixed dragging a card in a narrow matrix, where the quadrants are in one column: holding the card near the top or bottom edge now scrolls the page, and the copy under the pointer and the marked quadrant stay right while it scrolls.
- (#335) Fixed the keyboard focus getting lost when you moved a completed card with the keys to a quadrant where it does not show. The focus now goes to the **Completed** heading of that quadrant.
- (#335) Fixed the keyboard focus getting lost when the focused task left its list, because you completed, deleted or changed it, or a sync did. Once the task has left, the next one now gets the focus, or the previous one at the end of the list. A quick second press of Ctrl+Enter (Cmd+Enter on Mac), or holding it down, does not complete that next task too.
- (#4) Fixed **Assign to task…** and **Change task…** in the focus record, which left out subtasks and asked for "the parent task". They now open the same search as the **Focus on** card, and so does **Make subtask of…** in the task details.
- (#4) Fixed the popovers for a tag and for moving a day in the task details, which stayed open but no longer listened to the keyboard after a click on the text beside them. Such a click now closes them.
- (#4) Fixed an open popover, such as the date of a task, still standing there without the keyboard focus when you switched to another section with a hotkey and came back. Switching now closes it, and a date you entered is saved.
- (#4) Fixed the keyboard focus getting lost when you remove a tag in the task details. It now goes to **Add tag**.
- (#4) Fixed the keyboard focus getting lost when you remove a value you picked in Quick Add, such as a date or a priority, with its ×. It now goes to the next value, else to the previous one, a recognized chip or the title.
- (#4) Fixed the keyboard focus getting lost after the note picker of Quick Add closes, with a note picked or not. The focus now goes back to the **Priority, list, tags and note** button.
- (#4) Fixed Escape, Tab and the arrow keys doing nothing in the **Date** and **Priority, list, tags and note** popovers of Quick Add, and in the repeat options there, after a click on a heading or an empty part of them.
- (#4) Fixed an open **Date** or **Priority, list, tags and note** popover of an add bar staying open and no longer listening to the keyboard after a click on the plus icon or a gap in the bar. Such a click now closes it.
- (#4) Fixed Escape doing nothing in the small panel that edits a recognized date, list or note of an add bar, after a click on its text and on its **Apply** and **Cancel** buttons.
- (#4) Fixed Escape not closing the **Unscheduled** list of the calendar after a click on its title, an empty part of it or the checkbox of a task.
- (#4) Fixed Escape and Enter doing nothing in the field for a new section after a click on the message under it, such as the one for a name that is taken.
- (#4) Fixed Ctrl+Z (Cmd+Z on Mac) doing nothing after a click on the checkbox of a task, on text or on an empty part of the page, after a click beside an open popover of an add bar, or with Caps Lock on.
- (#4) Fixed Enter, held a little too long, doing more than one thing: it also chose the first thing in the popover, dialog or picker it had just opened, such as the first task under **Make subtask of…**, opened the popover it had just closed again, saved a new task right after you picked its list or note, and asked for an amount above 0 after you added one to a habit.
- (#4) Fixed Escape and Enter acting on a field while you were still composing text in it, as you do to type Japanese or Chinese: Escape closed **Quick add task**, the other dialogs with a field and the field for a new section, and put back the old title of a task, and Enter left the title.

## Security
