# How Logwell works

Logwell keeps your tasks inside Obsidian, next to your notes, without turning every task into a note. Your tasks live in one database file in your vault, and you can link any task to a regular note when you want more room to write. Every view—lists, boards, calendar, matrix, and focus—reads the same tasks.

## A task is open or done

A task is either **open** or **completed**. There is no other status—if you want a stage such as "In progress", add a [section](lists-and-tags.md#add-a-section) for it.

All a task needs is a title, such as "Call the bank". Every other detail is optional.

## What each part answers

| Question | Part of Logwell | Learn more |
| --- | --- | --- |
| Where does this belong? | **List**, and optionally a **section** inside it. Each task belongs to one list. | [Lists, sections and tags](lists-and-tags.md) |
| What is it about? | **Tags**. Add as many as you like, across all lists. | [Lists, sections and tags](lists-and-tags.md#tag-a-task) |
| When do I plan to do it? | **Scheduled** date, with an optional time and duration. | [Tasks](tasks.md#set-a-date-a-deadline-and-a-duration) |
| When must it be done? | **Deadline**, separate from the scheduled date. | [Tasks](tasks.md#set-a-date-a-deadline-and-a-duration) |
| How much does it stand out in a list? | **Priority** (high, medium, low, or none). | [Tasks](tasks.md#set-a-priority) |
| Which quadrant does it sit in? | **Urgent** and **Important** flags. | [Eisenhower matrix](matrix.md) |

## Priority and the matrix are separate

**Priority** and the **Urgent** and **Important** flags do different jobs, and changing one never changes the other.

- **Priority** colors a task's checkbox (red for high, yellow for medium, blue for low) and lets you sort or group any list.
- **Urgent** and **Important** alone place a task in the [Eisenhower matrix](matrix.md).

For example, you can mark "Call the bank" as **Urgent** and **Important** so it sits in **Urgent and important**. Its priority can stay **None** with a plain checkbox, or **High** if you want it red and at the top of a priority-sorted list.

## The life of a task

```mermaid
flowchart LR
  Add --> Organize --> Plan --> Do
  Do -->|Complete| Completed
  Completed -->|Reopen| Do
  Do -->|Delete| Trash["Trash (30 days)"]
  Trash -->|Restore| Do
```

Organizing and planning are optional—you can complete or delete a task at any step. Deleting moves a task to the [Trash](views.md#restore-a-deleted-task) for 30 days before it is removed for good.

## Repeating tasks

A repeating task is one task with many days, not a new copy each time. Each day can be done, skipped, or missed, and completing the current day moves the task to its next date. Past days stay in one history, and any day can link its own note; see [Repeating tasks](repeating-tasks.md).
