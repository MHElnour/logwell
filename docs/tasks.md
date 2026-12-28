# Tasks

A task is something you want to do, such as "Pay rent" or "Call the bank". All it needs is a title; everything else is optional. See [How Logwell works](how-logwell-works.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/today-dark.png">
  <img src="images/today-light.png" alt="The Today view: overdue and today tasks with tags, lists, durations, time focused and dates on each row">
</picture>

## Add a task

1. Click the add bar, click the **Quick add task** button at the top of a view, or run the **Quick add task** command.
2. Type a title and any details, such as `Pay rent friday @Home`.
3. Press Enter to save the task.

A title alone in the **Quick add task** command, **Inbox**, or **Upcoming** goes to **Inbox** with no date. From another view's add bar or **Quick add task** button, it gets today's date in **Today**, or that view's list or tag. See [Quick Add](quick-add.md).

## Complete or reopen a task

Click the checkbox, press Ctrl+Enter (Cmd+Enter on Mac) on a focused row, or choose **Complete** in the row menu.

- Click the checkbox again or choose **Reopen** to reopen a completed task; its subtasks stay as they are.
- When you complete a repeating task, it finishes the current date and shows the next one.

## Set a date, a deadline and a duration

1. Click a row to open its details.
2. Click the date in the header to show the fields.
3. Click **Scheduled**, **Deadline**, or **Duration**.

- **Scheduled:** when you plan to do the task, with an optional time.
- **Deadline:** when it must be done, separate from **Scheduled**. Repeating tasks have no deadline.
- **Duration:** the planned length. The [calendar](calendar.md) sizes the block by it.

In the window of a date:

- Click **Today**, **Tomorrow**, **Next week**, **Tonight**, or **Clear** to save at once. **Tonight** uses your **Evening time** setting; a repeating task has no **Clear**.
- Pick a day, or type a date such as `Friday 6pm` as in [Quick Add](quick-add.md), and set a time below the month. A time alone, such as `6pm`, keeps the chosen day.
- Click **OK**, press Enter, or click outside to save; press Escape to discard.
- Invalid text gets a red frame and is not saved. On a phone, the time field opens the phone's time picker.

In the window of **Duration**, pick a preset or type a whole number of minutes from 1 to 1440. It saves on Enter or close; Escape discards it, and any other entry shows a message without saving.

Times use your **Time zone** setting, or your device zone. See [Views](views.md) for **Today** and **Upcoming**.

## Set a priority

Priority is **High**, **Medium**, **Low**, or **None**, always in that order.

Click the priority flag in the details pane, pick one in the row menu, or type `!1`, `!2`, or `!3` in [Quick Add](quick-add.md). Priority never changes the [Eisenhower matrix](matrix.md) quadrant.

## Add subtasks

A task can have subtasks, one level deep.

- Type in the **Add subtask** bar in the details pane. It reads dates, tags, and priority like [Quick Add](quick-add.md). A typed `@list` stays in the title because a subtask shares its parent's list and section.
- Open **More task actions** and choose **Make subtask of…** to make a task a subtask, or **Make top-level task** to turn it back.
- When you complete the last subtask, the parent stays open. When you complete a parent with open subtasks, choose **Complete all (N)** when asked.
- A subtask cannot repeat. When a repeating task moves to a new date, its subtasks come back unchecked. See [Repeating tasks](repeating-tasks.md).

## Link a description note

A task can link one vault note. It stays an ordinary Markdown file, and Logwell stores only its path.

- Click **Link existing note** to pick a note.
- Click **Create description note** to make and open an empty note named after the task in **Description note folder**, defaulting to `Task notes`. The folder is created when needed. If the name is taken, the new note gets a number, such as `Pay rent (2)`.
- When you edit the note, the details preview updates. Click **Open note** for a tab, or hold Alt for a split.
- Click **Change** to pick another note, or **Unlink** to remove the link.
- When you rename or move the note in Obsidian, the link follows.
- Click **Relink** or **Unlink** if the pane says **Description note not found**. When one note shares the name, **Relink to** offers it.
- Check **Also linked from** for other tasks sharing the note.

A repeating task has no note of its own: each day links an existing note. See [Keep a note for each day](repeating-tasks.md#keep-a-note-for-each-day).

Logwell never copies, edits, or deletes your notes, except a note created by [TickTick sync](ticktick-sync.md).

## Duplicate or delete a task

- Choose **Duplicate** for an open copy below the task, with the same details, note link, and subtask copies. The copy of a repeating task has the current day's note on its first day.
- Choose **Delete** to move the task and its subtasks to the Trash, with an **Undo** notice. Confirm with **Move to trash** when it has subtasks.

Deleted tasks stay in the Trash for 30 days, then are deleted for good. See [Restore a deleted task](views.md#restore-a-deleted-task).

## Undo

Click **Undo** on a notice, press Ctrl+Z (Cmd+Z on Mac) outside a text field, or run **Undo last task change**.

- Logwell keeps the last 50 changes.
- The **Undo** button on a notice undoes only that change, and says if another change happened since.
- If an item changed since, Undo refuses and drops that step; the next Undo takes the step before it.
- When you rename a note in Obsidian, its task links follow, and Undo does not change that back. Deleting permanently, emptying Trash, and the 30-day clean-up cannot be undone.

## Edit a task in the details pane

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/task-details-dark.png">
  <img src="images/task-details-light.png" alt="Quarterly report selected in Today with its details pane open: the date, the title, the linked note, three subtasks and Focused: 1h 40m of 2h planned">
</picture>

Click a row to open its details. From top to bottom:

- **Header:** the checkbox, the date or **No date**, the priority flag, **More task actions**, and **Close details**. Click the date to show the fields; it says **Details** while open, and another click hides them.
- **Subtask of** and the parent's title on a subtask; click it to open the parent.
- **Title:** edit it in place; an empty title restores the old one.
- **Fields:** **Scheduled**, **Repeat**, **Deadline**, **Duration**, **List**, and **Matrix**. Subtasks hide **Repeat** and keep their parent's **List**.
- **This day:** the day shown, its state, and **Move…** on a repeating task. See [Open one day of a repeating task](repeating-tasks.md#open-one-day-of-a-repeating-task).
- **Note**, **Tags** with **Add tag** or `+`, and **Subtasks** on top-level tasks.
- Focused time, such as "Focused: 1h 40m of 2h planned", once you have focused.
- **Start focus** and **Delete** at the bottom. See [Focus](focus.md).

### Change a field

Click a field to edit it in a small window below it; press Escape or click outside to close it. Selecting another task closes any open window so edits never save to the next task.

- Hover over **Scheduled**, **Deadline**, or **Duration** and click **×** to clear it. On a touch screen, **×** always shows. Repeating tasks have no **×** on **Scheduled**.
- On an open task, a past date is red.

## Use the task menus

Right-click a row, or press the Context menu key or Shift+F10, to open the row menu:

- **Open details**, **Complete** or **Reopen**, **Start focus**, **Duplicate**, and **Delete**.
- **Schedule for today**, **Schedule for tomorrow**, **Schedule for next week**, and **Clear schedule**, which is disabled on repeating tasks.
- **Priority** items, **Move to list…**, **Move to section…** on top-level tasks in lists with sections, and **Move to quadrant** items.
- On active repeating tasks: **Skip this occurrence**, **Edit repeat…**, and **Stop repeating**.

Click **More task actions** in the details header for **Duplicate**, **Make subtask of…**, **Make top-level task**, **Urgent**, **Important**, **Show ID and timestamps**, and **Delete**.

## Read a task row

A row has two lines: the title and date on the first line, and all other marks in one fixed order on the small gray second line. A long title is cut off with "…", while a long second line wraps instead of hiding anything. A task with no extra marks uses one line.

| Mark on the second line | What it means |
| --- | --- |
| Colored dot and name | The list, hidden inside its own view and **Inbox**. |
| `#name` in color | A tag. Every tag is shown. |
| Alarm clock and date | The deadline with a scheduled date. Red means missed. |
| Arrow | A moved repeating day or time. Hover to see where it was. |
| Circular arrow | The task repeats. Hover for the rule, such as "Repeats every Fri at 16:10". |
| `2/5 subtasks` | Subtasks done out of the total. |
| Page icon | The linked note, or a repeat's current day note. Click it on a completed day to open it. |
| Timer and `1h` | Planned duration, before any focus time is recorded. |
| Target and `25m of 30m` | Focused time, with planned duration if set, or `25m` alone. |
| `Urgent` or `Important` | The matrix flags, hidden inside the matrix. |
| `Not synced` | This open task does not sync, although its list syncs with TickTick. |

- The date on the first line is gray, red when late, and blue when today.
- A deadline-only task shows its deadline there with an alarm clock. An alarm clock always means a deadline.
- Under a day heading, such as **Today** or a day in **Upcoming**, the row shows only the time, nothing for an all-day task, or the alarm clock alone for a deadline-only all-day task.
- A completed task is faint, with no line through its title.
- The checkbox takes the priority color: red for high, yellow for medium, and blue for low.

On a focused row: **Up** and **Down** move between rows, **Enter** or **Space** opens details, **Ctrl+Enter (Cmd+Enter on Mac)** completes or reopens, and **Context menu** or **Shift+F10** opens the row menu.

## Good to know

- **Title length:** A task title can be up to 500 characters.
- **Read-only databases:** While the database is read-only, Undo is refused like any other change.
- **Undo after a TickTick sync:** Undo is refused and dropped if a synced task or section uses a tag, list, or section you just created or a tag you renamed, or if a synced subtask sits under a task you just created. Rename or delete it from its menu instead.
- **Deleted subtask after sync:** If TickTick sync moved the parent to the Trash after you deleted its subtask, Undo is refused and the subtask stays in Trash. Restore it as a top-level task.
