# How Logwell works

Logwell keeps your tasks inside Obsidian, next to your notes, without turning every task into a note. A task is open or done. Everything else is optional.

Your tasks live in one database file in your vault, and you can link any task to a regular note when you want more room to write. Every view reads the same tasks: lists, boards, the calendar, the Eisenhower matrix, and the focus timer.

## A task is open or done

A task is either **open** or **completed**. There is no other status. If you want a stage such as "In progress", add a [section](lists-and-tags.md#add-a-section) for it.

A title alone, such as "Call the bank", is enough to add a task.

## What each part answers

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

- Set a **Priority** to color the checkbox red for high, yellow for medium, or blue for low, and to sort or group any list.
- Set **Urgent** or **Important** to place a task in the [Eisenhower matrix](matrix.md).

For example, mark "Call the bank" as **Urgent** and **Important** so it sits in **Urgent and important**. Leave its priority at **None** for a plain checkbox, or set it to **High** for a red checkbox at the top of a priority-sorted list.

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

Organize and plan while a task is open, if you want to. Deleting moves an open or completed task to the [Trash](views.md#restore-a-deleted-task) for 30 days before it is removed for good. Restoring brings it back in the same state it had.

## Repeating tasks

A repeating task is one task with many days, not a new copy each time. Each day can be done, skipped, or missed, and completing the current day moves the task to its next date. Past days stay in one history, and any day can link its own note; see [Repeating tasks](repeating-tasks.md).
