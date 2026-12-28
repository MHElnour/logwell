# Tasks

A task is something you want to do, such as "Pay rent" or "Call the bank". Every task needs only a title; dates, deadlines, lists, tags, priorities, subtasks, and a linked note are all optional. For the big picture, see [How Logwell works](how-logwell-works.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/today-dark.png">
  <img src="images/today-light.png" alt="The Today view: overdue and today tasks with tags, lists, durations, time focused and dates on each row">
</picture>

## Add a task

1. Click the add bar at the top of a list view, or run the command **Quick add task**.
2. Type a title, plus any details you want such as `Pay rent friday @Home`.
3. Press Enter to save the task.

A title alone in **Quick add task** or **Inbox** creates an open task in **Inbox** with no date. In other views, the add bar presets that view's list, today's date (in **Today**), or that tag (in a tag view). See [Quick Add](quick-add.md) for everything you can type.

## Complete or reopen a task

Click a task's checkbox, press Ctrl+Enter (Cmd+Enter on Mac) on a focused row, or choose **Complete** in the row menu.

- To reopen a completed task, click its checkbox again or choose **Reopen** in the row menu. Its subtasks stay as they are.
- Completing a repeating task finishes its current date and shows the next one.

## Read a task row

A task row has two lines. The first line shows the title and, on the right, the date. The second line is small and gray and holds every other mark in one fixed order, wrapping instead of hiding anything. A task with no extra marks uses one line.

| Mark on the second line | What it means |
| --- | --- |
| Colored dot and name | The list (hidden inside that list's own view, including **Inbox**). |
| `#name` in color | A tag. Every tag on the task is shown. |
| Alarm clock and date | The deadline, when the task also has a scheduled date. Red means a missed deadline. |
| Arrow | One day of a repeating task that you moved to another day or time. Hover to see where it was. |
| Circular arrow | The task repeats. Hover to read the rule, such as "Repeats every Fri at 16:10". |
| `2/5 subtasks` | Completed subtasks out of the total. |
| Page icon | The task has a description note (for a repeating task, the note for its current day). On a completed day, click it to open that day's note. |
| Timer and `1h` | Planned duration, when no focus time has been recorded yet. |
| Target and `25m of 30m` | Focused time, with the planned duration when there is one (or `25m` alone when there is none). |
| `Urgent` or `Important` | The matrix flags (hidden inside the Eisenhower matrix). |
| `Not synced` | An open task in a TickTick-synced list that does not sync. |

How colors and dates work on a row:

- **Date on the first line:** Gray by default, red when late, and blue when it is today.
- **Deadline-only tasks:** A task with only a deadline shows it on the first line with an alarm clock. An alarm clock always means a deadline.
- **Under a day heading:** In groups that already name the day, such as **Today** or a day in **Upcoming**, the row does not repeat that day. It shows only the time, or nothing for an all-day task (a deadline-only all-day task shows the alarm clock alone).
- **Completed tasks:** Shown faint, with no line through the title.
- **Priority checkbox:** Red for high, yellow for medium, blue for low, and uncolored for none.

Keyboard shortcuts on a focused row:

- **Up** and **Down:** Move between rows.
- **Enter** or **Space:** Open the details pane.
- **Ctrl+Enter (Cmd+Enter on Mac):** Complete or reopen the task.
- **Context menu** key or **Shift+F10:** Open the row menu.

## Edit a task in the details pane

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/task-details-dark.png">
  <img src="images/task-details-light.png" alt="Quarterly report selected in Today with its details pane open: the date, the title, the linked note, three subtasks and Focused: 1h 40m of 2h planned">
</picture>

Click a task row to open its details pane. From top to bottom, the pane shows:

- **Header:** The checkbox, the date (or **No date**), a priority flag, **More task actions**, and **Close details**. Click the date to show the fields; the button then says **Details**, and another click hides them.
- **Subtask of** and the parent's title (for a subtask). Click the parent's title to open it.
- **Title:** Edit it in place and press Enter or click outside to save. An empty title restores the old one.
- **Fields (when expanded):** **Scheduled**, **Repeat** (top-level tasks only), **Deadline** (non-repeating tasks only), **Duration**, **List** (fixed for subtasks), and **Matrix**.
- **This day** (for a repeating task): The day shown and its state, with **Move…** to move that day. See [Open one day of a repeating task](repeating-tasks.md#open-one-day-of-a-repeating-task).
- **Note:** Preview and actions for the linked note. See [Link a description note](#link-a-description-note).
- **Tags:** Current tags and **Add tag** (a `+` button once tags are added).
- **Subtasks** (top-level tasks only): Subtask list and the **Add subtask** bar.
- **Focused time:** Shown once you have focused on the task, such as "Focused: 1h 40m of 2h planned".
- **Bottom bar:** **Start focus**, which starts a [focus timer](focus.md), and **Delete**, which moves the task to the Trash.

### Use field popovers

Click any field to edit it in a popover below it. Press Escape or click outside to close the popover. Selecting another task closes any open popover, so nothing you started for one task is saved to the next.

- **Clear a field:** Hover over **Scheduled**, **Deadline**, or **Duration** and click **×** (on a touch screen, **×** always shows). A repeating task's **Scheduled** line has no **×**.
- **Past dates:** Any date that has passed is shown in red.
- **Pick a date:** Click **Today**, **Tomorrow**, **Next week**, **Tonight** (today at your **Evening time** setting), or **Clear** to save at once. A repeating task's date has no **Clear**.
- **Type a date or time:** Pick a day on the calendar, or type a date as in [Quick Add](quick-add.md) (such as `Friday 6pm`), and set a time below the month. A time alone (such as `6pm`) keeps the chosen day. Click **OK**, press Enter, or click outside to save; press Escape to discard.
- **Invalid dates and phone pickers:** Text that is not a date or time gets a red frame and is not saved. On a phone, the time field opens the phone's time picker.
- **Duration:** Pick a preset or type a whole number of minutes from 1 to 1440. A typed duration saves when the popover closes or when you press Enter; Escape discards it. Any other entry shows a message and is not saved.

### Use the task menus

- **More task actions** (in the details header): **Duplicate**, **Make subtask of…**, **Make top-level task**, **Urgent**, **Important**, **Show ID and timestamps**, and **Delete**.
- **Row menu** (right-click a row): **Open details**, **Complete** (or **Reopen**), **Start focus**, **Schedule for today**, **Schedule for tomorrow**, **Schedule for next week**, **Clear schedule**, the priorities, **Move to list…**, **Move to section…** (top-level tasks in lists with sections), the **Move to quadrant** items, **Duplicate**, and **Delete**. On an active repeating task, the menu also shows **Skip this occurrence**, **Edit repeat…**, and **Stop repeating**, and **Clear schedule** is disabled.

## Set a date, a deadline and a duration

- **Scheduled** is when you plan to do the task: a date, or a date and a time.
- **Deadline** is when it must be done. It is separate from the scheduled date.
- **Duration** is the planned length, from 1 to 1440 minutes. The [calendar](calendar.md) sizes the task's block by it.

Times show in your **Time zone** setting, which uses your device zone unless you set one. See [Views](views.md) for which tasks appear in **Today** and **Upcoming**.

## Set a priority

Priority is **High**, **Medium**, **Low**, or **None**, and every picker, menu, and filter lists them in that order.

Set it with the flag in the details pane, the row menu, or `!1`, `!2`, or `!3` in [Quick Add](quick-add.md). Priority never changes a task's [Eisenhower matrix](matrix.md) quadrant.

## Add subtasks

A task can have subtasks, one level deep.

- Type in the **Add subtask** bar in the details pane. It reads dates, tags, and priority like [Quick Add](quick-add.md), while a typed `@list` stays in the title because a subtask always stays in its parent's list and section.
- To turn an existing task into a subtask, open **More task actions** and choose **Make subtask of…**, then pick the parent. Choose **Make top-level task** to turn it back.
- Completing the last subtask leaves the parent open. Completing a parent with open subtasks asks first; choose **Complete all (N)** to complete them together.
- A subtask cannot repeat. A repeating task can have subtasks, and they come back unchecked with each new date. See [Repeating tasks](repeating-tasks.md).

## Link a description note

A task can link one Markdown note in your vault for its long description. The note stays an ordinary note, and Logwell stores only its path.

- **Link existing note** picks a note from your vault.
- **Create description note** makes an empty note named after the task in your **Description note folder** (`Task notes` by default) and opens it. The folder is created when needed, and a taken name gets a number such as `Pay rent (2)`.
- The details pane shows a live preview of the note as you edit it. Click **Open note** to open it in a tab; hold Alt for a split.
- Click **Change** to link another note or **Unlink** to remove the link.
- When you rename or move the note in Obsidian, the link follows—even in a database you are switching away from at that moment.
- If the note is missing, the pane shows **Description note not found** with **Relink** and **Unlink**. If one note in your vault has the same name, **Relink to** offers it.
- Several tasks can link the same note. The pane lists the others under **Also linked from**.

A repeating task has no note of its own: each of its days can link an existing note. See [Keep a note for each day](repeating-tasks.md#keep-a-note-for-each-day).

Logwell never copies, edits, or deletes your notes, except a note created by [TickTick sync](ticktick-sync.md).

## Duplicate or delete a task

- **Duplicate** makes an open copy right below the task, with the same details, the same note link, and copies of its subtasks. The copy of a repeating task gets the note of the current day, on its first day.
- **Delete** moves the task and its subtasks to the Trash, and a notice offers **Undo**. When the task has subtasks, confirm with **Move to trash** first.

The Trash keeps a deleted task for 30 days, then deletes it for good. To bring one back, see [Restore a deleted task](views.md#restore-a-deleted-task).

## Undo

Most task changes show a notice with **Undo**. You can also press Ctrl+Z (Cmd+Z on Mac) outside a text field, or run the command **Undo last task change**.

- Logwell keeps the last 50 changes.
- The **Undo** button on a notice undoes only that change. If another change was made since, the notice says so instead.
- If something a step would change was edited since, Undo refuses and drops that step from the history; the next Undo takes the step before it.
- Following note renames, deleting permanently, emptying the Trash, and the 30-day clean-up cannot be undone.

## Good to know

- **Title length:** A task title can be up to 500 characters.
- **Repeating tasks and deadlines:** A repeating task cannot have a deadline.
- **Read-only databases:** While the database is read-only, Undo is refused like every other change.
- **Undo with TickTick sync:** Undo is refused (and the step leaves the undo history) if a task or section synced from TickTick uses a tag you just created or renamed, or a list or section you just created, or if a subtask synced from TickTick sits under a task you just created. Rename or delete it from its menu instead.
- **Undoing a deleted subtask after TickTick sync:** If TickTick sync moved a subtask's parent to the Trash after you deleted the subtask, undoing the delete is refused and the subtask stays in the Trash. Restoring it from the Trash brings it back as a top-level task.
