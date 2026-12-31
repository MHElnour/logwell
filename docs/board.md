# Board

The board is useful when you want to see where everything stands at once. It shows a view as columns of cards, and you move a task by dragging its card. In a list, each section is a column. In Today and Upcoming, each day is a column.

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

A card carries the same marks as a list row, on the same lines and in the same order, so you only have to learn them once. See [Tasks](tasks.md#read-a-task-row). What differs is the layout:

- A long title runs over several lines. The date is beside its first line, or under the title in a narrow column.
- A column is narrow, so a card shows one tag and `+N`, no subtask bar, the focused time without the planned time, and icons for the repeat and **Not synced**.
- In a day column, a card shows only its time, and nothing for an all-day task, because the heading already names the day.

A subtask sits inside its parent's card when both are in the same column. It always shows there, with its own marks under its title. Otherwise it has its own card, with the parent's name in front.

Click a card to open its details. Each column except Overdue has a plus button that adds a task to that column.

## Move cards between columns

Drag a card when a task's day or section changes.

- Drag a card to another day to reschedule it. It keeps its time.
- Drag an overdue card to Today to move its date to today. Its deadline moves too when both its schedule and deadline are past.
- Drag a card to a section column to move it into that section.

The Overdue column takes no drops, and a subtask stays with its parent. Press Escape to cancel a drag. After every move, a notice offers **Undo**.

## Reorder cards and columns

To put the most pressing task on top, drag a card up or down within its column. This works when the sort is **Sort: default**. See [Views](views.md#sort-a-view) for sorting.

The order is shared by every view, so a task you move up in Today also moves up in its list. Only the card you drag moves, and every other task keeps its place in every view.

In a list, drag a section column's header to move the section. "No section" stays first.

## See completed tasks

Finished tasks stay close to their column. Every task column except Overdue ends with its own Completed group. See [Views](views.md#review-what-you-finished) for how the group works.

## Move cards with the keyboard

You can move cards without the mouse. With a card focused:

- Alt+Left and Alt+Right (Option+Left and Option+Right on Mac) move it one column to the left or right.
- Alt+Up and Alt+Down (Option+Up and Option+Down on Mac) move it within its column, under **Sort: default**.

Focus stays on the card after the move.
