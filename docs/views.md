# Views

You rarely want to see every task at once. Views show the part you need now: what is due today, what comes next, one list, one tag or what you have finished. Pick a view in the sidebar of the Tasks section, then sort it, group it, search in it or switch it to a board.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/today-dark.png">
  <img src="images/today-light.png" alt="Today in the list layout, with Overdue and Today groups">
</picture>

## Find your way around

- The row of icons at the top opens **Tasks**, **Calendar**, **Focus**, **Habits**, **Matrix** and **Search**. On narrow phones, these six icons move to a bar at the bottom.
- Below them are **Today**, **Upcoming**, **Inbox**, your lists, your tags, **Completed** and **Trash**. If you click one from another page, you go to **Tasks** on it.
- The database file name and **Data** are at the bottom.

The number next to a view counts its open tasks, and next to **Trash** it counts the deleted items. Each page stays as you left it while you visit another.

To see one task in full, click it to open its [details](tasks.md#edit-a-task-in-the-details-pane).

The menu button in the header hides and shows the sidebar. On a narrow page the sidebar opens over the page, and a click beside it closes it.

## See what is due today

Start your day in **Today**. It shows your open tasks with a date or a deadline of today or earlier. Tasks from earlier days sit under **Overdue**, and the rest under **Today**. In other views, a past date shows in red on the row.

If you have habits, they sit above the list. See [Habits](habits.md#habits-in-today).

## Plan the coming days

Look in **Upcoming** when you want to see what is coming. It shows your open tasks dated from tomorrow on, grouped by day. The [**Upcoming days**](settings-and-commands.md) setting decides how many days it covers, and it is 14 by default.

A task that is due today or overdue stays in **Today**, even if it has a later date too. A repeating task shows once, on the date it is on.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/upcoming-dark.png">
  <img src="images/upcoming-light.png" alt="The Upcoming view: tasks grouped under Tomorrow, Thu, Oct 8, Fri, Oct 9 and the following days">
</picture>

## Open a list or a tag

When you want to work on one area, open **Inbox**, a list or a tag to see its open tasks. See [Lists, sections and tags](lists-and-tags.md). In **Today** and **Upcoming**, a subtask is its own row, with its parent's name in front.

## Review what you finished

**Completed** is your record of finished work. It lists every completed task, newest first. Each time you complete a repeating task, a completed task for that date joins the list. See [Repeating tasks](repeating-tasks.md#review-and-reopen-past-dates).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/completed-dark.png">
  <img src="images/completed-light.png" alt="The Completed view: finished tasks newest first, including several dates of Water plants, each with its list and completion date">
</picture>

The other views end with a collapsed group, such as **Completed · 3**. It holds the completed tasks that the view showed while they were open. In **Today** that includes overdue tasks you completed today.

Click the group to open it, and **Show more** adds 20 tasks at a time. A completed subtask stays under its open parent.

When you complete a task, it stays where it was for a moment, also under **Overdue**, and then moves into the group. To hide the group in every view, open **View options** (the ⋯ button) and turn off **Show completed**.

## Restore a deleted task

If you deleted a task by mistake, you can get it back from **Trash**, which holds deleted tasks until they are removed for good. See [Duplicate or delete a task](tasks.md#duplicate-or-delete-a-task) for how long they stay.

1. Click **Trash** in the sidebar.
2. Click **Restore** next to a task to put it back, with its subtasks.

A restored task may come back a little different. A task whose list is gone returns to Inbox, one whose section is gone goes to No section, and tags that no longer exist are dropped.

To remove one task for good, click **Delete permanently** and confirm. To remove them all, click **Empty trash** and confirm. This cannot be undone.

## Search inside a view

To find a task in a long view, type in **Search this list** in the header. Only tasks whose title contains the text stay visible. The box clears when you change view.

## Sort a view

Change the order when you want to see what is urgent or important first. Open **View options** and pick a sort:

- **Sort: default** is your own order. Drag rows to change it.
- **Sort: by date** puts the earliest date first and tasks without a date last.
- **Sort: by priority** lists High, Medium, Low, then no priority.

The sort applies to every view in the Tasks section. Your own order is shared by every view; see [Board](board.md#reorder-cards-and-columns).

## Group a view

Groups split a view under headings, so related tasks sit together. In the list layout, open **View options**, choose **Group by…** and pick a grouping. Each view offers its own choices:

| View | Choices | Default |
| --- | --- | --- |
| Today and Upcoming | **Date**, **List**, **Priority**, **Tag**, **None** | Date |
| Inbox and lists | **None**, **Section**, **Date**, **Priority**, **Tag** | None |
| Tags | **None**, **Date**, **List**, **Priority** | None |

**Tag** lists each task once, under its first tag. **Section** shows every section, even an empty one; see [Lists, sections and tags](lists-and-tags.md#add-a-section).

## Drag a task to another group

You can change a task by dragging its row. This works in Today, Upcoming, Inbox, lists and tags.

- Drag a row up or down to reorder it. This works under **Sort: default**, and a parent moves with its subtasks.
- Drag a row onto another group to change that value: its day, priority, section or list. A new day keeps the task's time. This works under every sort.

Only the row you drag moves. Every other task keeps its place in every view, including tasks of the same list that this view does not show.

**Overdue**, **No date** and tag groups take no drops. After a move, a notice such as "Moved "Pay rent" to High." offers **Undo**.

## Switch to a board

Today, Upcoming, Inbox and lists have a **List** and **Board** switch in the header. See [Board](board.md).

## Search everything

Use **Search** when you do not remember where something is. Open it from the top of the sidebar (or the bottom bar on phones), or run **Open search**, and type in the box.

Results come under **Lists**, **Habits** and **Tasks**, and you click a result to open it. When the results mix open and completed tasks, the completed ones sit in a collapsed group at the end, such as **Completed · 3**. It opens with all of them.

Turn on **Also search description notes** to match linked notes too. Logwell never stores their text. Matches update when you type, when a linked note changes, and when you return to Search.

Under the search box is a row of filters: **Lists**, **Tags**, **Date**, **Status**, **Note**, **Priority** and **Matrix**, with **Sort by** at the end. **Tags** shows once you have a tag. Click one to open its small window, and it stays highlighted while its filter is on.

- In **Lists**, **Tags**, **Priority** and **Matrix** you can pick several. Click a pick again to remove it.
- In **Tags**, choose **Any** or **All** of the picked tags.
- In **Date**, **Date range** takes a **From** day, a **To** day or both.
- **Note** is about whether a task has a description note.

A task must pass every filter you set. Within **Lists**, **Priority** and **Matrix**, matching one of your picks is enough.

**Sort by** picks **Default order** or **Priority**. **Clear**, above the search box, resets the filters and keeps the sort.

For the calendar's and the matrix's own **View options**, see [Calendar](calendar.md) and [Eisenhower matrix](matrix.md).

## Use a narrow window

In a narrow window, the details open over the list and the sidebar hides. Click **Show lists** to open the sidebar. In a wide window, **Hide lists** gives the list more room.
