# Calendar

The calendar is where you see what each day holds. It shows your scheduled tasks by day and hour, and you can move work around by dragging it. Open it with **Calendar** at the top of the sidebar (or the bottom bar on phones), or with the command **Open calendar**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/calendar-week-dark.png">
  <img src="images/calendar-week-light.png" alt="The week view of the calendar with timed blocks, an all-day row, today highlighted and the current time line">
</picture>

## Move between weeks and months

The header tells you which range you are looking at, such as "Oct 5 – Oct 11, 2026" or "October 2026".

- **Previous week** and **Next week** step one week. In the month view they are **Previous month** and **Next month**. A step opens on the 1st of the month, or on today in the current month.
- **Today** returns to the week or month that holds today.
- **Week** and **Month** switch the view.

The week starts on the day you pick in the **Week starts on** [setting](settings-and-commands.md). When you visit other sections, the calendar remembers its view, the range, your filters and the scroll position.

## Choose what the calendar shows

At first the calendar shows every task and subtask that has a date or a deadline in the range. If that is too much, open **View options**, the ⋯ button at the end of the header:

- **Lists…** and **Tags…** tick the lists and tags to show. You can pick several in a row. A dot on the button means the calendar is narrowed.
- **Show completed** adds completed tasks, faint and struck through. It is off by default, so a task leaves the calendar when you complete it.

## Read the week view

The week view shows when each thing happens. Each day is a column with 24 hour rows, today's header is highlighted, and a line marks the current time. The grid opens at about 07:00, or about an hour before the current time if today is in view and that is later.

- **Timed tasks** are blocks at their time. A block is as tall as the task's planned duration. A task with a time but no duration gets a half-hour block with a dashed edge, marked "no duration".
- Blocks that overlap sit side by side. In a wide day up to four fit; when more overlap, the day draws three and a "+k" button, such as "+5", at the time the others start. In a narrow day, as in a small window, up to two fit; when more overlap, the day draws one and the button. Which of the two it is follows the width of the days, for example when you open the details beside the week.
- Click a "+k" button for a list of every task that starts within that hour, with its time, and click a task there to open it. With the keyboard, move through the list with the Up and Down arrow keys. Escape closes it.
- A block that runs past midnight continues at the top of the next day.
- **The all-day row** at the top lists tasks that have a date but no time, and deadlines, marked with an alarm clock. When a task's date and deadline are the same day, it shows once, at its time if it has one, with the alarm clock.
- The all-day row shows three entries a day, then "+k more", which opens the whole row. **Show less** closes it again.
- On the day the clocks go forward, the skipped hour is hatched. On the day they go back, the repeated hour is marked "×2".

Each entry has a colored left edge for its list, or an orange edge for a deadline. An open task whose date or time has passed is muted, with a red edge. A missed deadline has a red edge, alarm clock and text.

## Read the month view

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/calendar-month-dark.png">
  <img src="images/calendar-month-light.png" alt="The month view of the calendar, with up to three entries a day and repeating tasks faded">
</picture>

The month view is for the bigger picture. It shows the whole weeks around the month. Each day shows how many entries it has and lists up to three: tasks with a date, then timed tasks with their start time, then deadlines. After them comes "+k more". Click the day number or "+k more" to open that week.

## Open a task

To see or change a task, click its entry, or focus it and press Enter or Space. The details open, and when you change the date or time there, the entry moves. See [Edit a task in the details pane](tasks.md#edit-a-task-in-the-details-pane).

## Move a task to another day or time

When plans change, drag the entry with the mouse or a pen. Each drop is one change, with an **Undo** notice.

- **A timed block** moves to another day or time. Times snap to 15 minutes, and the task keeps its duration. For a block that runs past midnight, you can drag either part.
- **An all-day entry** moves to another day in the all-day row and stays without a time.
- **In the month view**, drag an entry to another day. A timed task keeps its time.

A "+k" button and the tasks in its list cannot be dragged, because the button stands for several tasks at once. To move one of them, click it in the list and change its date or time in the details. You can drop a task on a "+k" button, as on any other time of that day.

A timed block cannot go onto the all-day row, and an all-day entry cannot go onto the hour grid. The calendar marks such a spot as refused, and the drop does nothing.

Entries that show only a deadline cannot be dragged, so change them in the details pane. If you drag a task whose date and deadline are the same day, only its date moves. The deadline stays.

A drop works from the task as it is when you let go, so a change that came in during the drag, such as from TickTick sync, is kept.

For a [repeating task](repeating-tasks.md#move-a-repeating-task-to-another-day), you can drag the current date or a coming one. A day it cannot go to is marked as refused, and a drop there changes nothing and says why. If the date was completed or the repeat changed during the drag, the drop does nothing.

Touch drag is not supported. On a touch screen, change dates in the details pane.

## Change how long a task takes

If something needs more or less time, drag the bottom edge of its timed block. The planned duration changes in 15-minute steps, with a minimum of 15 minutes, and the block cannot run past midnight.

A repeating task has no edge to drag, and neither does a block that already runs past midnight. Change the duration in the details pane.

## Schedule a task from the Unscheduled drawer

Open tasks without a date wait in the **Unscheduled** drawer, so you can give them a day from the calendar. Click **Unscheduled** in the header, which shows how many there are. Tasks with only a deadline are listed too, repeating tasks never are, and the drawer follows the view options.

Drag a task from the drawer onto the calendar:

- Onto an hour in the week view, to give it that day and time. If it has a planned duration, the block uses it.
- Onto the all-day row, or a day in the month view, to give it that date with no time.

In the drawer you can also click a task to open its details, or tick its checkbox to complete it. To close the drawer, press Escape in it or use **Close unscheduled tasks** (the x button).

## Use the calendar in a narrow window

The calendar still works when space is small. The Unscheduled drawer and the details pane float over the grid, the drawer hides while the details pane is open, and dropping a task onto either panel does nothing. Below 800 pixels wide, the week scrolls sideways and the month view hides the times.

## Repeating tasks

A repeating task shows every date in the range with a repeat icon, or an arrow for a date you moved to another day. A page icon after the title marks a day that has a note. Click a date to [open that day](repeating-tasks.md#open-one-day-of-a-repeating-task) in the details.

A day the repeat no longer falls on stays when it has a note, as an outline without color.

When you set the repeat to **Never**, the days you completed and those with a note stay too, without the repeat icon. When you choose **Stop repeating**, the task is completed, so its days show only with **Show completed** on. See [Repeating tasks](repeating-tasks.md#in-lists-and-the-calendar).
