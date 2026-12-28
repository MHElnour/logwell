# Task block in notes

You can see your tasks inside a note, such as a project note or a daily page, without leaving it. A task block puts a live list there, of your open tasks, your completed ones, or both. It shows the tasks that match the filters you write and updates by itself.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/block-dashboard-dark.png">
  <img src="images/block-dashboard-light.png" alt="The Autumn planning note in reading view with a task block showing its filters, a count of 4 tasks and the matching task rows">
</picture>

From the block you can complete a task, reopen a completed one, or open it in Logwell. You add, edit and reorder tasks in the app.

## Add a block to a note

To add a block, type a code block with the language `logwell`, and write one filter per line:

````
```logwell
list: Work
section: Planning
scheduled: this week
```
````

Move the cursor out of the block in Live Preview, or switch to reading view, to see the list. A note can hold several blocks, also inside callouts and embedded notes.

A block needs at least one `list`, `tag`, `due`, `scheduled` or `linked` line to say which tasks to show. Without one, it asks for it instead of listing every task. `section`, `priority`, `quadrant` and `status` alone do not choose tasks.

## Choose which tasks to show

Write each filter as `key: value`. Capitals do not matter, and blank lines are ignored. Each filter can appear once, and a task has to match every line.

| Filter | What it matches | Example |
| --- | --- | --- |
| `status` | `open` (the default), `completed` or `all`. With `completed` the block lists completed tasks instead of open ones, and with `all` it lists both. See [Show completed tasks](#show-completed-tasks). | `status: completed` |
| `list` | Tasks in the list with that name. Use `Inbox` for the Inbox. Capitals, spaces, `-` and `_` do not matter, and an exact name wins, so `list: homework` finds "Home work". | `list: Home` |
| `section` | Tasks in that section of the list. It needs a `list` line. | `section: Planning` |
| `tag` | Tasks with that tag or a tag nested under it. | `tag: errands` or `tag: home, work` |
| `due` | `today`, `overdue`, `this week`, `next 7 days`, one date as `DD-MM-YYYY`, or a range like `01-10-2026 to 15-10-2026`. Matches a task's deadline only. | `due: overdue` or `due: 20-10-2026` |
| `scheduled` | The same values. Matches a task's planned date only; for a repeating task, its current occurrence. | `scheduled: 20-10-2026 to 25-10-2026` |
| `priority` | `high`, `medium`, `low` or `none`. | `priority: high, medium` |
| `quadrant` | A quadrant of the [Eisenhower matrix](matrix.md): `1` to `4`, or `urgent and important`, `important not urgent`, `urgent not important`, `neither`. | `quadrant: 1` |
| `linked` | `this note`: tasks whose [description note](tasks.md) is the note that holds the block; for a repeating task, the note of its current day. | `linked: this note` |

For `tag`, `priority` and `quadrant`, you can write several values with commas between them. A task then has to match any one of them.

About tags:

- `tag: home` also matches `#home/garden`.
- Write a nested tag by its own name (`tag: garden`) or its full path.
- A tag name may be written with or without `#`.
- Renaming a tag does not change `tag:` lines in your notes. Edit them yourself.

`due` and `scheduled` each look at one date. `due: overdue` means the deadline has passed, and `scheduled: overdue` means the planned date has passed. The Date filter in [Search](views.md) is different, because it looks at both dates at once.

A repeating task has no deadline, so `due` never shows it. `scheduled` uses its current occurrence. If you write both lines, a task needs a deadline and a planned date that each match.

`this week` runs from the first to the last day of the current week, as set by **Week starts on** (see [Settings and commands](settings-and-commands.md)).

Write a date as day, month, year, with two digits for the day and for the month: `02-10-2026` is 2 October 2026. A range has two dates joined by `to`. Both days are included, and the first must not be after the second.

The date can be in the past or the future, and spaces and capitals around `to` do not matter. Month names, weekdays, words like `tomorrow`, slashes and year-first dates are not read.

In an embedded note, `linked: this note` means the embedded note. Renaming the note does not break the block.

## Show completed tasks

A block can also show what you have already done. Without a `status` line, or with `status: open`, it shows open tasks only. Add `status: completed` to list completed tasks instead. Add `status: all` to show both: first the open tasks, then the completed ones.

A completed block shows the rows of the **Completed** view in [Views](views.md). These are completed tasks, plus one row for each completed occurrence of a repeating task, newest first. Subtasks are not nested under their parents; each is its own row.

Every other filter narrows the rows as usual. For a completed occurrence:

- `list`, `section`, `tag`, `priority` and `quadrant` look at its task.
- `scheduled` and `linked` look at that day and its note.
- `due` never shows it, because a repeating task has no deadline.

Completed tasks and completed days are never overdue. So `due: overdue` and `scheduled: overdue` show nothing in a completed block, and nothing completed in a block with `status: all`.

````
```logwell
status: completed
list: Work
```
````

## Read the block

The rows look like the rows in Logwell, with the date, tags, subtask count and priority, but they have no menu and cannot be dragged. Open tasks are in the list's usual order, and completed ones are newest first. A subtask shows under its parent when both match. A subtask that matches without its parent shows with the parent's title in front of it. When the block has no `list` line, each row also shows its list.

The header lists your filters, a `status` line included, and shows how many tasks matched; a subtask counts with its parent. A long result scrolls inside the block.

## Complete a task

You can complete a task right in the note. Tick its checkbox. A notice says what was completed and offers **Undo**. A task with open subtasks asks first, as it does in the app: choose **Complete all (n)** to complete them all. A repeating task completes its current occurrence.

The row stays a moment so you see the check, then leaves. Tick it again in that moment to reopen the task.

In a block with `status: all` the row does not leave. It moves from the open tasks to the completed ones, and unticking moves it back. The exception is a block that filters for overdue tasks: a completed task is never overdue, so its row stays a moment and then leaves.

In a completed block, untick a row to reopen it, as in the **Completed** view:

- A completed task is open again, with no notice. The row stays a moment, then leaves the block. Tick it again in that moment to complete it again.
- A completed day of a repeating task reopens that day, and a notice ("Reopened ... for <date>") offers **Undo**. The row leaves the block at once.

## Open a task or the app

- Click a row to open the task in Logwell, in its list, with its details pane open.
- Click **Open in Logwell** in the top-right corner of the block to open the app on the view closest to your filters.

The view is chosen in this order. A block with `status: all` skips the first line.

1. **Completed**, when there is a `status: completed` line.
2. The list, when there is a `list` line.
3. The tag, when the `tag` line comes down to one tag. A child tag listed with its parent counts as the parent.
4. Today, for `due` or `scheduled` with `today` or `overdue`, and Upcoming for other dates.

If none of these fit, the button only opens the app.

In Live Preview, clicking a row, a checkbox or **Open in Logwell** leaves the cursor where it was, so the block stays drawn.

## Use the keyboard

You can use a block without a mouse. Tab to a row and use Up and Down to move between rows. Enter or Space opens the task, and Ctrl+Enter (Cmd+Enter on Mac) completes it.

## When the block updates

There is nothing to refresh. The block redraws a moment after any change to your tasks. This includes a change of what syncs with TickTick that adds or removes a task's "Not synced" mark. A block in a collapsed callout, or on a tab you are not looking at, waits until you see it.

After midnight, a block that depends on the date, such as `scheduled: today` or `due: today`, moves on to the new day by itself within a minute.

If you open a different database, or close it, the blocks follow. If you turn Logwell off while a note with a block is open, the block says "Logwell is not running.".

## Fix a block that shows a message

| The block says | What to do |
| --- | --- |
| No list named "Wrok". | Check the list name. Sections and tags have messages like this one. |
| "homework" matches several lists: Home work, Home-work. Use the exact name. | Two lists differ only by spaces, `-` or `_`. Type the full name of one. |
| Unknown filter "colour". | Use one of the filters above. |
| Unknown due value "soon". Use today, overdue, this week, next 7 days, a date like 20-10-2026, or a range like 01-10-2026 to 15-10-2026. | Use one of the values the message lists. A date needs a two-digit day and month and must be a real day, and a range must end on or after its start. `scheduled` has the same message; `priority`, `quadrant` and `linked` list their own values. |
| A tag name is missing in "home,". | A comma has nothing after or before it. Remove it or write the tag name. |
| Expected "key: value", got "...". | Add the colon after the filter name. |
| Unknown status value "done". Use open, completed or all. | Write `status: open`, `status: completed` or `status: all`. |
| Add a list, tag, due, scheduled or linked line to choose which tasks to show. | The block has none of those lines. Add one; `section`, `priority`, `quadrant` and `status` do not count. |
| Duplicate filter "list". | Keep one line for each filter. |
| The "tag" filter needs a value. | Write a value after the colon. |
| section needs a list filter. | Add a `list` line for the section's list. |
| No tasks found. | The filters are fine, and no task matches them: no open task, or no completed one with `status: completed`. |
| Open a Logwell database to see tasks. | Open or create a database (see [Getting started](getting-started.md)). The block fills in. |

If a block has several problems, it lists each one. The message replaces the rows until you fix the block.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/block-message-dark.png">
  <img src="images/block-message-light.png" alt="The Autumn planning note with a task block error box saying No list named &quot;Wrok&quot;.">
</picture>

## Examples

Here are some blocks you can copy. For the action items of a meeting, link tasks to the meeting note, then show them in it:

````
```logwell
linked: this note
```
````

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/block-meeting-dark.png">
  <img src="images/block-meeting-light.png" alt="The Weekly check-in note with a task block set to linked: this note, listing the three tasks linked to the note">
</picture>

Errands whose planned date has passed:

````
```logwell
tag: errands
scheduled: overdue
```
````

Home and work tasks planned for today:

````
```logwell
tag: home, work
scheduled: today
```
````

Tasks you finished in the Home list:

````
```logwell
status: completed
list: Home
```
````

Tasks in the Home list whose deadline has passed:

````
```logwell
list: Home
due: overdue
```
````
