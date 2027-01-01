# Tasks

A task is something you want to do, such as "Pay rent" or "Call the bank". All it needs is a title. Everything else is optional, so add it when it helps you. See [How Logwell works](how-logwell-works.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/today-dark.png">
  <img src="images/today-light.png" alt="The Today view: overdue and today tasks with tags, lists, durations, time focused and dates on each row">
</picture>

## Add a task

1. Click the add bar, click the **Quick add task** button at the top of a view, or run the **Quick add task** command.
2. Type a title and any details, such as `Pay rent friday @Home`.
3. Press Enter to save the task.

Where a task with only a title goes depends on where you add it:

- With the **Quick add task** command, or in **Inbox** or **Upcoming**, it goes to **Inbox** with no date.
- From the add bar or **Quick add task** button in **Today**, it gets today's date.
- From the add bar or **Quick add task** button in a list or tag view, it gets that list or tag.

To learn what else you can type, see [Quick Add](quick-add.md).

## Complete or reopen a task

When you finish a task, click its checkbox. You can also press Ctrl+Enter (Cmd+Enter on Mac) on a focused row, or choose **Complete** in the row menu.

- To reopen a completed task, click the checkbox again or choose **Reopen**. Its subtasks stay as they are.
- When you complete a [repeating task](repeating-tasks.md#complete-or-skip-a-date), a completed task is left on that date, and the task moves on to the next one.

## Set a date, a deadline and a duration

A task can have a scheduled date, a deadline, and a duration.

- **Scheduled:** when you plan to do the task, with an optional time.
- **Deadline:** when it must be done, separate from **Scheduled**. Repeating tasks have no deadline.
- **Duration:** the planned length. The [calendar](calendar.md) sizes the block by it.

You set them in the task's details:

1. Click a row to open its details.
2. Click the date in the header to show the fields.
3. Click **Scheduled**, **Deadline**, or **Duration**.

In the window of a date:

- Click **Today**, **Tomorrow**, **Next week**, **Tonight**, or **Clear** to save at once. **Tonight** uses your **Evening time** setting. A repeating task has no **Clear**.
- Pick a day, or type a date such as `Friday 6pm`, as in [Quick Add](quick-add.md). You can set a time below the month. A time alone, such as `6pm`, keeps the chosen day.
- To save, click **OK**, press Enter, or click outside. To discard, press Escape.
- Text that is not valid gets a red frame and is not saved.
- On a phone, the time field opens the phone's time picker.

In the window of **Duration**, you can pick a preset or type a whole number of minutes from 1 to 1440. It is saved when you press Enter or close the window, and Escape discards it. If you type anything else, you see a message and nothing is saved.

Times use your **Time zone** setting, or your device zone. To see how dated tasks show up in **Today** and **Upcoming**, read [Views](views.md).

## Set a priority

A priority shows how much a task matters. It is **High**, **Medium**, **Low**, or **None**, always in that order.

To set it, click the priority flag in the details pane or pick one in the row menu. In [Quick Add](quick-add.md), you can type `!1`, `!2`, or `!3`. Priority never changes the [Eisenhower matrix](matrix.md) quadrant.

## Add subtasks

When a task has several steps, you can add them as subtasks, one level deep.

- To add one, type in the **Add subtask** bar in the details pane. It reads dates, tags, and priority like [Quick Add](quick-add.md). If you type `@list`, it stays in the title, because a subtask shares its parent's list and section.
- To turn a task into a subtask, open **More task actions** and choose **Make subtask of…**. Type part of the parent's title and choose it. To turn it back, choose **Make top-level task**.
- When you complete the last subtask, the parent stays open.
- When you complete a parent that has open subtasks, Logwell asks you first. If you choose **Complete all (N)**, it completes the parent and the open subtasks together.
- A subtask cannot repeat. When a repeating task moves to a new date, its subtasks come back unchecked. See [Repeating tasks](repeating-tasks.md).

## Link a description note

If you want more room to write about a task, you can link it to one note in your vault. The note stays an ordinary Markdown file, and Logwell stores only its path.

- To use a note you already have, click **Link existing note**. Type part of its name and choose it. Each note shows its folder at the right.
- To start a new one, click **Create description note**. This makes and opens an empty note named after the task in **Description note folder**, which is `Task notes` unless you change it. The folder is created when needed. If the name is taken, the new note gets a number, such as `Pay rent (2)`.
- When you edit the note, the preview in the details updates. Click **Open note** to open it in a tab, or hold Alt (Option on Mac) to open it in a split.
- To pick another note, click **Change**. To remove the link, click **Unlink**.
- You can rename or move the note in Obsidian, and the link follows it.
- If the pane says **Description note not found**, click **Relink** or **Unlink**. When one note has the same name as the missing one, **Relink to** offers it.
- Under **Also linked from**, you can see other tasks that share the note.

On a repeating task, the note belongs to the date the task is on. See [Link a note to a repeating task](repeating-tasks.md#link-a-note-to-a-repeating-task).

Logwell never copies, edits, or deletes your notes, except a note created by [TickTick sync](ticktick-sync.md).

## Pin tasks to a panel

When a few tasks matter most, you can keep them in a small panel beside your notes. You can pin up to 5 open tasks, subtasks included.

1. Right-click a task and choose **Pin**. If there is no **Logwell pinned** panel yet, it opens on the right side with the task in it.
2. In the panel, click a checkbox to complete its task. Click a row to open the task in the app, or right-click it for the row menu.
3. To take a task out of the panel, right-click it and choose **Unpin**.

It is a normal Obsidian panel. Drag it to either side, above or below another panel, or into a tab or window of its own, and Obsidian keeps it there. If you closed it, run the command **Open pinned tasks**.

A completed or deleted task leaves the panel. **Undo** or restoring it brings it back, unless you pinned or unpinned a task in the meantime. A repeating task stays pinned when you complete it.

A small companion visits the panel. It climbs up to the checkbox of a pinned task, sits there for five minutes and says a line now and then. It comes by itself when a task has been pinned for two hours or longer, at most once an hour and only while you can see the panel. With more than one such task, it goes to the one with the highest priority.

- To choose who it is, click **Companion**, the button after the count, and pick **Stub**, **Acorn**, **Drop** or **Newt**. The one you pick comes at once. Pick **None** to turn it off.
- Your clicks go through it, so the checkbox under it works as always. Touch it with the pointer and it falls off.
- Complete its task and it cheers, then leaves.

If your system is set to reduce motion, it fades in and out instead of climbing and falling.

## Duplicate or delete a task

- To make a copy, choose **Duplicate**. You get an open copy below the task, with the same details and note link, and copies of its subtasks. A copy of a repeating task keeps its repeat.
- To remove a task, choose **Delete**. The task and its subtasks move to the Trash, and you see a notice with **Undo**. If the task has subtasks, you are first asked to confirm with **Move to trash**.

With [calendar sync](calendar-sync.md#delete-or-unschedule-a-task), a task you move to the Trash also loses its event, with anything you added to the event.

Deleted tasks stay in the Trash for 30 days, and are then deleted for good. See [Restore a deleted task](views.md#restore-a-deleted-task).

## Undo

If you change something by mistake, you can take it back. Click **Undo** on a notice, press Ctrl+Z (Cmd+Z on Mac) outside text fields, popovers and an add bar you have started to fill in, or run **Undo last task change**. Holding the keys down undoes one change; press again for the next.

- Logwell keeps the last 50 changes.
- The **Undo** button on a notice undoes only that change. If another change happened since, it tells you.
- If an item changed since, Undo refuses, so that it never overwrites the later edit. That step leaves the history, and next time, Undo takes the step before it.
- When you rename a note in Obsidian, its task links follow, and Undo does not change that back.
- Deleting permanently, emptying Trash, and the 30-day clean-up cannot be undone.

## Edit a task in the details pane

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/task-details-dark.png">
  <img src="images/task-details-light.png" alt="Quarterly report selected in Today with its details pane open: the date, the title, the linked note, three subtasks and Focused: 1h 40m of 2h planned">
</picture>

The details pane is where you see and change one task. Click a row to open it. From top to bottom:

- **Header:** the checkbox, the date or **No date**, the priority flag, **More task actions**, and **Close details**. Click the date to show the fields. While they are open it says **Details**, and another click hides them.
- On a subtask, **Subtask of** and the parent's title. Click it to open the parent.
- **Title:** edit it right there. If you leave it empty, the old title comes back.
- **Fields:** **Scheduled**, **Repeat**, **Deadline**, **Duration**, **List**, and **Matrix**. Subtasks hide **Repeat** and keep their parent's **List**.
- **Note**, **Tags** with **Add tag** or `+`, and **Subtasks** on top-level tasks.
- Focused time, such as "Focused: 1h 40m of 2h planned", once you have focused.
- **Start focus** and **Delete** at the bottom. See [Focus](focus.md).

### Change a field

To change something, click its field. A small window opens below it, and you can press Escape or click outside to close it. If you select another task, any open window closes, so your edits never end up in the wrong task.

- To clear **Scheduled**, **Deadline**, or **Duration**, hover over it and click **×**. On a touch screen, **×** always shows. Repeating tasks have no **×** on **Scheduled**.
- On an open task, a past date is red.

## Use the task menus

You can do a lot with a task without opening it. Right-click its row, or press the Context menu key or Shift+F10, to open the row menu:

- **Open details**, **Complete** or **Reopen**, **Start focus**, **Duplicate**, and **Delete**.
- **Pin** or **Unpin** on open tasks. See [Pin tasks to a panel](#pin-tasks-to-a-panel).
- **Schedule for today**, **Schedule for tomorrow**, **Schedule for next week**, and **Clear schedule**, which is disabled on repeating tasks.
- **Priority** items, **Move to list…**, **Move to section…** on top-level tasks in lists with sections, and **Move to quadrant** items.
- On repeating tasks: **Skip this occurrence**, **Edit repeat…**, and **Stop repeating**.

Click **More task actions** in the details header for **Duplicate**, **Make subtask of…**, **Make top-level task**, and **Show ID and timestamps**. To change the matrix quadrant or delete the task, use the **Matrix** field and the **Delete** button of the pane.

## Read a task row

A row has up to three lines. The first has the title and date. The other two have the task's other marks, always in the same order, with a thin line between two marks. A line with nothing on it is left out. A long title is cut off with "…".

| Mark on the second line | What it means |
| --- | --- |
| Colored dot and name | The list, hidden inside its own view and **Inbox**. |
| `#name` | A tag, its `#` in the tag's color. Three tags show, then `+N`. Hover `+N` to see them all. |
| `Urgent` or `Important` | The matrix flags, hidden inside the matrix. |

| Mark on the third line | What it means |
| --- | --- |
| Alarm clock and date | The deadline with a scheduled date. Red means missed. |
| Branch icon, `2/5` and a bar | Completed subtasks out of the total. The bar turns green when all are done. |
| Target and `25m / 30m` | Focused time, with planned duration if set, or `25m` alone. |
| Timer and `1h` | Planned duration, before any focus time is recorded. |
| Page icon | The linked note. |
| `Not synced` | This open task does not sync, although its list syncs with TickTick. |
| Circular arrow and `every Fri` | The task repeats. Hover for the whole rule, such as "Repeats every Fri at 16:10". |

In a narrow list, board column or matrix quadrant, a row shows one tag and `+N`, no bar, the focused time without the planned time, and icons for the repeat and **Not synced**. Long list and tag names end in "…". When there is even less room, the date moves under the title.

- The date is gray, red when late, and blue when today.
- A deadline-only task shows its deadline there with an alarm clock. An alarm clock always means a deadline.
- Under a day heading, such as **Today** or a day in **Upcoming**, the row does not repeat the day. It shows only the time, and nothing for an all-day task. A deadline-only all-day task shows the alarm clock alone.
- A completed task is faint, with no line through its title.
- The checkbox takes the priority color: red for high, yellow for medium, and blue for low.

On a focused row, you can use these keys:

- Up and Down move between rows.
- Enter or Space opens details.
- Ctrl+Enter (Cmd+Enter on Mac) completes or reopens.
- The Context menu key or Shift+F10 opens the row menu.

When the focused row leaves the list, for example because you completed or deleted the task, the focus goes to the next row. At the end of the list it goes to the previous one. For a moment Ctrl+Enter does nothing there, so a quick second press after the task has left does not complete the next one. This works the same in lists, search, the board, the matrix, the calendar's **Unscheduled** list and task blocks.

## Good to know

- **Title length:** A task title can be up to 500 characters.
- **Pins and databases:** Pins are kept with Logwell's settings, not in your database. If you switch to another database and pin or unpin there, the pins of the first one are lost.
- **Read-only databases:** While the database is read-only, Undo is refused like any other change.
- **Undo after a TickTick sync:** After a sync, Undo refuses some steps, and they leave the history. This happens when:
  - A synced task or section uses a tag, list, or section you just created.
  - A synced task or section uses a tag you renamed.
  - A synced subtask sits under a task you just created.

  Instead, rename or delete the tag, list, section or task you created or renamed, from its menu.
- **Deleted subtask after sync:** Say you deleted a subtask, and TickTick sync then moved its parent to the Trash. Undo is refused and the subtask stays in Trash. To get it back, restore it as a top-level task.
