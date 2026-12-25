# Board

The board shows a view as columns of cards, so you can see where everything stands and move tasks with a drag. In a list, each section is a column. In Today and Upcoming, each day is a column.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/board-dark.png">
  <img src="images/board-light.png" alt="The Work list as a board with the sidebar hidden and columns for No section, Planning, In progress and Review">
</picture>

## Open the board

Today, Upcoming, Inbox and every list have a **List** and **Board** switch in the header. Click **Board**. Each view keeps its own choice while the Logwell tab is open.

| View | Columns |
| --- | --- |
| Today | Your [habits](habits.md), when a habit is active today (it reads "Nothing scheduled today" when none is due). Overdue, when something is overdue. Then Today. |
| Upcoming | One column per day, from tomorrow, empty days included, named as rows name dates: "Tomorrow", then "Mon, Oct 5". |
| Inbox and lists | "No section", then each section, then **Add section** (hidden while the database is read-only). |

To create sections, see [Lists, sections and tags](lists-and-tags.md#add-a-section).

## Read a card

A card shows the task's title. Under it are its tags, then its deadline, repeat icon, subtask count, note, planned or focused time, matrix flags and **Not synced**, in the same order and with the same marks as the list rows (see [Tasks](tasks.md#read-a-task-row)). The bottom line of the card has the list on the left and the date on the right; a long list name ends in "…". In a day column, a card shows only its time (nothing for an all-day task), because the column's heading already names the day. Click a card to open its details. A subtask sits inside its parent's card when both are in the same column, and always shows there, with its date first on one line under its title. Otherwise the subtask has its own card, with the parent's name in front.

Each column except Overdue has a plus button that adds a task to that column.

## Move cards between columns

- Drag a card to another day to reschedule it. It keeps its time.
- Drag an overdue card to Today to move its date to today. Its deadline moves too when both its schedule and deadline are past.
- Drag a card to a section column to move it into that section.

The Overdue column takes no drops, and a subtask stays with its parent. Press Escape to cancel a drag. Every move shows a notice with **Undo**.

## Reorder cards and columns

Drag a card up or down within its column. This works when the sort is **Sort: default**. The order is shared by every view: moving a task up in Today also moves it up in its list. Only the card you drag moves: every other task keeps its place in every view. See [Views](views.md) for sorting.

In a list, drag a section column's header to move the section. "No section" stays first.

## See completed tasks

Every task column except Overdue ends with its own Completed group. See [Views](views.md) for how the group works.

## Move cards with the keyboard

With a card focused:

- Alt+Left and Alt+Right move it to the next column.
- Alt+Up and Alt+Down move it within its column, under **Sort: default**.

Focus stays on the card after the move.
