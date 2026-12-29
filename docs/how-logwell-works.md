# How Logwell works

Logwell keeps your tasks inside Obsidian, next to your notes. You do not need to make a note for each task. Each task is open or completed. Everything else is optional.

Your tasks live in one database file in your vault. When you want more room to write, you can link a task to a regular note. Every view reads the same tasks: lists, boards, the calendar, the Eisenhower matrix, and the focus timer.

## A task is open or done

A task is either **open** or **completed**. There is no other status, and "completed" is the app's word for done. If you want a stage such as "In progress", you can add a [section](lists-and-tags.md#add-a-section) for it.

You can add a task with only a title, such as "Call the bank". Dates, tags and the rest can wait until you need them.

## What each part answers

Here is where to put each thing you know about a task.

| Question | Part of Logwell | Learn more |
| --- | --- | --- |
| Where does it belong? | **List**, then a **section** inside it. Each task belongs to one list. | [Lists, sections and tags](lists-and-tags.md) |
| What is it about? | **Tags**. Add as many as you like, across all lists. | [Lists, sections and tags](lists-and-tags.md#tag-a-task) |
| When will I do it? | **Scheduled** date, with an optional time and duration. | [Tasks](tasks.md#set-a-date-a-deadline-and-a-duration) |
| When must it be done? | **Deadline**, separate from the scheduled date. | [Tasks](tasks.md#set-a-date-a-deadline-and-a-duration) |
| How much does it matter? | **Priority**: high, medium, low, or none. | [Tasks](tasks.md#set-a-priority) |
| What should I do first? | **Urgent** and **Important**, which place it in the matrix. | [Eisenhower matrix](matrix.md) |

## Priority and the matrix are separate

**Priority** and the **Urgent** and **Important** flags do different jobs. Changing one never changes the other.

- Set a **Priority** to color the checkbox red for high, yellow for medium, or blue for low. You can also sort or group any list by priority.
- Set **Urgent** or **Important** to place a task in the [Eisenhower matrix](matrix.md).

Say you mark "Call the bank" as **Urgent** and **Important**. It then sits in **Urgent and important**. You can leave its priority at **None** for a plain checkbox, or set it to **High** for a red checkbox at the top of a list sorted by priority.

## The life of a task

```mermaid
flowchart LR
  Add --> Open
  Open -->|Complete| Completed
  Completed -->|Reopen| Open
  Open -->|Delete| Trash["Trash (30 days)"]
  Completed -->|Delete| Trash
  Trash -->|Restore| Open
  Trash -->|Restore| Completed
```

While a task is open, you can organize it and plan it. If you delete a task, open or completed, it stays in the [Trash](views.md#restore-a-deleted-task) for 30 days. After that, it is removed for good. When you restore it, it comes back in the same state it had.

## Repeating tasks

A repeating task is one task with many days, so you do not get a new copy each time. Each day can be done, skipped, or missed, and when you complete the current day, the task moves to its next date.

Your past days stay in one history, and any day can link its own note. To learn more, see [Repeating tasks](repeating-tasks.md).
