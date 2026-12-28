# Tasks

A task is something you want to do, such as "Pay rent" or "Call the bank". All it needs is a title; everything else is optional. See [How Logwell works](how-logwell-works.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/today-dark.png">
  <img src="images/today-light.png" alt="The Today view: overdue and today tasks with tags, lists, durations, time focused and dates on each row">
</picture>

## Add a task

1. Click the add bar in a list view, or run **Quick add task**.
2. Type a title and any details, such as `Pay rent friday @Home`.
3. Press Enter to save.

A title alone in **Quick add task**, **Inbox**, or **Upcoming** goes to **Inbox** with no date. In **Today**, it presets today's date; in a list or tag view, it presets that list or tag. See [Quick Add](quick-add.md).

## Complete or reopen a task

Click the checkbox, press Ctrl+Enter (Cmd+Enter on Mac) on a focused row, or choose **Complete** in the row menu.

- Click the checkbox again or choose **Reopen** to reopen it; subtasks stay as they are.
- Complete a repeating task to finish one date and show the next.

## Set a date, a deadline and a duration

Open details, click the date in the header, then click **Scheduled**, **Deadline**, or **Duration**.

- **Scheduled:** when you plan to do it, with an optional time.
- **Deadline:** when it must be done, separate from **Scheduled**.
- **Duration:** planned length, from 1 to 1440 minutes; the [calendar](calendar.md) sizes the block by it.

In the date small window:

- Click **Today**, **Tomorrow**, **Next week**, **Tonight**, or **Clear** to save at once. **Tonight** uses your **Evening time** setting; repeating tasks have no **Clear**.
- Pick a day or type a date like `Friday 6pm` as in [Quick Add](quick-add.md), and set a time below the month. A time alone like `6pm` keeps the chosen day.
- Click **OK**, press Enter, or click outside to save; press Escape to discard.
- Invalid text gets a red frame and does not save. On a phone, time uses the phone's time picker.

In the **Duration** small window, pick a preset or type 1 to 1440 whole minutes. Typing saves on Enter or close; Escape discards it, and invalid text shows a message without saving.

Times use your **Time zone** setting, or your device zone. See [Views](views.md) for what **Today** and **Upcoming** show.

## Set a priority

Priority is **High**, **Medium**, **Low**, or **None**, always in that order.

Click the flag in the details pane, pick a priority in the row menu, or type `!1`, `!2`, or `!3` in [Quick Add](quick-add.md). Priority never changes the [Eisenhower matrix](matrix.md) quadrant.

## Add subtasks

A task can have subtasks, one level deep.

- Type in the **Add subtask** bar in details. It reads dates, tags, and priority like [Quick Add](quick-add.md); a typed `@list` stays in the title because subtasks follow their parent's list and section.
- Choose **Make subtask of…** in **More task actions** to nest an existing task, or **Make top-level task** to unnest it.
- Complete the last subtask and the parent stays open. Completing a parent with open subtasks asks first: choose **Complete all (N)** to finish them together.
- Subtasks cannot repeat. A repeating task's subtasks come back unchecked each new date. See [Repeating tasks](repeating-tasks.md).

## Link a description note

Link one vault note for a long description. It stays an ordinary Markdown file; Logwell stores only its path.

- Click **Link existing note** to pick a note from your vault.
- Click **Create description note** to create and open an empty note in **Description note folder**, defaulting to `Task notes`. Logwell creates the folder when needed and numbers duplicates like `Pay rent (2)`.
- Edit the note and watch the details preview update. Click **Open note** to open a tab, or hold Alt for a split.
- Click **Change** to pick another note, or **Unlink** to remove the link.
- Rename or move the note in Obsidian and the link follows, even while switching away from that database.
- Click **Relink** or **Unlink** if the pane says **Description note not found**. When one note shares the name, **Relink to** offers it.
- Check **Also linked from** for other tasks sharing the note.

A repeating task has no note of its own: each day links an existing note. See [Keep a note for each day](repeating-tasks.md#keep-a-note-for-each-day).

Logwell never copies, edits, or deletes your notes, except a note created by [TickTick sync](ticktick-sync.md).

## Duplicate or delete a task

- Choose **Duplicate** for an open copy below the task, with its details, note link, and subtasks. A copied repeating task gets the current day's note on day one.
- Choose **Delete** to move the task and subtasks to the Trash, with an **Undo** notice. Confirm with **Move to trash** if it has subtasks.

The Trash keeps deleted tasks for 30 days, then deletes them for good. See [Restore a deleted task](views.md#restore-a-deleted-task).

## Undo

Click **Undo** on a notice, press Ctrl+Z (Cmd+Z on Mac) outside a text field, or run **Undo last task change**.

- Undo keeps the last 50 changes.
- A notice's **Undo** button undoes only that change, and says if another change happened since.
- If an item changed since, Undo refuses and drops that step; the next Undo takes the prior step.
- Renaming a note updates its task links, and Undo does not revert that. Deleting permanently, emptying Trash, and the 30-day clean-up cannot be undone.

## Edit a task in the details pane

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/task-details-dark.png">
  <img src="images/task-details-light.png" alt="Quarterly report selected in Today with its details pane open: the date, the title, the linked note, three subtasks and Focused: 1h 40m of 2h planned">
</picture>

Click a row to open its details. From top to bottom:

- **Header:** checkbox, date or **No date**, priority flag, **More task actions**, **Close details**. Click the date to toggle the fields; it shows **Details** while open.
- **Subtask of** and the parent's title on subtasks; click to open the parent.
- **Title:** edit in place; an empty title restores the old one.
- **Fields:** **Scheduled**, **Repeat**, **Deadline**, **Duration**, **List**, and **Matrix**. Subtasks hide **Repeat** and keep their parent's **List**; repeating tasks hide **Deadline**.
- **This day:** the shown day, its state, and **Move…** on a repeating task. See [Open one day of a repeating task](repeating-tasks.md#open-one-day-of-a-repeating-task).
- **Note**, **Tags** with **Add tag** or `+`, and **Subtasks** on top-level tasks.
- Focused time, such as "Focused: 1h 40m of 2h planned", once you have focused.
- **Start focus** and **Delete**, fixed at the bottom. See [Focus](focus.md).

### Change a field

Click a field to edit it in a small window below; Escape or clicking outside closes it. Selecting another task closes it so edits never save to the wrong task.

- Hover over **Scheduled**, **Deadline**, or **Duration** and click **×** to clear it; on a touch screen, **×** always shows. A repeating task's **Scheduled** line has no **×**.
- On an open task, a past date is red.

## Use the task menus

Right-click a row, or press Context menu or Shift+F10:

| Action | Row menu items |
| --- | --- |
| Open, finish, or focus | **Open details**, **Complete** or **Reopen**, **Start focus** |
| Active repeats | **Skip this occurrence**, **Edit repeat…**, **Stop repeating** |
| Dates | **Schedule for today**, **Schedule for tomorrow**, **Schedule for next week**, **Clear schedule** |
| Priority and matrix | **Priority** items, **Move to quadrant** items |
| Lists and sections | **Move to list…**, **Move to section…** |
| Copy or remove | **Duplicate**, **Delete** |

**Clear schedule** is disabled on repeats; **Move to section…** shows on top-level tasks in lists with sections.

Click **More task actions** in the details header for **Duplicate**, **Make subtask of…**, **Make top-level task**, **Urgent**, **Important**, **Show ID and timestamps**, and **Delete**.

## Read a task row

A row has two lines: title and date on the first, and marks in fixed order on a small gray second line. Tasks with no marks use one line; long lines wrap.

| Mark on the second line | What it means |
| --- | --- |
| Colored dot and name | The list, hidden inside its own view and **Inbox**. |
| `#name` in color | A tag; every tag is shown. |
| Alarm clock and date | Deadline alongside a scheduled date. Red means missed. |
| Arrow | Moved repeating day or time. Hover to see where it was. |
| Circular arrow | The task repeats. Hover for the rule, such as "Repeats every Fri at 16:10". |
| `2/5 subtasks` | Subtasks done out of total. |
| Page icon | Linked note, or current day's note on a repeat. Click on completed days to open it. |
| Timer and `1h` | Planned duration, before any focus time is recorded. |
| Target and `25m of 30m` | Focused time, plus planned duration if set, or `25m` alone. |
| `Urgent` or `Important` | Matrix flags, hidden inside the matrix. |
| `Not synced` | Open task in a TickTick-synced list that does not sync. |

- First-line dates are gray, red when late, and blue when today.
- Deadline-only tasks show the deadline on the first line with an alarm clock; an alarm clock always means a deadline.
- Under a day heading like **Today** or a day in **Upcoming**, rows show only the time, nothing for all-day tasks, or the alarm clock alone for deadline-only all-day tasks.
- Completed tasks are faint, with no line through the title.
- Checkboxes take the priority color: red for high, yellow for medium, blue for low.

On a focused row: **Up** and **Down** move between rows, **Enter** or **Space** opens details, **Ctrl+Enter (Cmd+Enter on Mac)** completes or reopens, and the **Context menu** key or **Shift+F10** opens the row menu.

## Good to know

- **Title length:** Up to 500 characters.
- **Repeating tasks and deadlines:** Repeating tasks cannot have a deadline.
- **Read-only databases:** Undo is refused like every other change while read-only.
- **Undo after a TickTick sync:** Undo is refused and dropped if a synced task or section uses a tag, list, or section you just created or a tag you renamed, or if a synced subtask sits under a task you just created. Rename or delete it from its menu instead.
- **Deleted subtask after sync:** If TickTick sync trashed the parent after you deleted its subtask, Undo is refused and the subtask stays in Trash. Restore it as a top-level task.
