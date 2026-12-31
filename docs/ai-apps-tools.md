# AI apps tool reference

This is the page to look at when you want to know exactly what a connected AI app can ask Logwell. It lists each tool, its fields, errors and limits. For setup and privacy, see [Connect AI apps](ai-apps.md).

## Common rules

- **Names or IDs:**
  - **Lists and sections:** pass the ID, exact name (ignoring case), or name ignoring spaces, `-` and `_`. Two lists can share a section name, such as Calls in Work and in Home. A section literally named `"none"` needs its ID.
  - **Tags:** pass the exact tag key (ignoring case; a leading `#` or `@` is ignored, while spaces, `-` and `_` are not), or a child tag's short name alone when no other tag owns it (for duplicate short names in older files, the oldest tag owns it; pass `parent/child` for a specific tag).
  - If a name is unknown, matches more than one thing, or is not in that list, the error lists up to 50 choices your key can see.
- **Dates:** Filter dates (`from`, `to`) and `currentOccurrence` are plain `YYYY-MM-DD` strings. Returned `schedule`, `deadline` and `movedFrom` values are `{ "kind": "date", "date": "YYYY-MM-DD" }` or `{ "kind": "datetime", "local": "YYYY-MM-DDTHH:mm", "tz": "America/New_York" }`. `createdAt`, `modifiedAt` and `completedAt` are UTC instants. Every successful answer of a read tool includes `today`, `displayZone` and `readOnly`. Errors do not.
- **What a key sees:** Only its lists. Anything else is "not found". A tag used only in other lists is hidden, and tasks in Trash count as using a tag. A visible child tag shows its parent. Tags that no task uses are visible as long as the key can see at least one list.

## Read tools

### `logwell_get_overview`

Returns `today`, `displayZone`, `weekStart`, `readOnly`, task `counts` (`today`, `overdue`, `upcoming`, `completed`), `lists` and `tags`.

- Each list has `id`, `name`, `openCount` and its `sections` (`id`, `name`).
- Each tag has `key`, `label`, `openCount` and `children`.

| Field | Required | When left out | Notes |
| --- | --- | --- | --- |
| `list` | Optional | All lists the key sees | One list only. |

With very many lists or tags, the answer is cut (lists stop past 20 KB). It then has `truncated` set, a `truncationHint` and the totals of what was cut.

### `logwell_find_tasks`

Lists and searches tasks. It never reads note text. All fields combine, except:

- `from` after `to` is refused.
- A `cursor` needs the same `view` and `sort`.
- `view="completed"` returns completed tasks only, and with `status="open"` it finds nothing.
- `view="inbox"` returns `not_found` for a key that cannot see Inbox.
- A field that is not in this table is refused.

| Field | Required | When left out | Notes |
| --- | --- | --- | --- |
| `view` | Optional | None | `today`, `upcoming`, `inbox` or `completed`. |
| `query` | Optional | None | Part of a title, ignoring case, up to 200 characters. |
| `list` | Optional | All lists the key sees | List ID or name. |
| `section` | Optional | Any section | `"none"` or `null`, section ID or name. Without `list`, the name must exist in only one list. |
| `tag` | Optional | Any tag | Child tags are included. |
| `status` | Optional | `open` (`completed` for `view="completed"`) | `open`, `completed` or `all`. |
| `date` | Optional | `any` | `any`, `overdue`, `today`, `next7`, `this_week`, `none` or `range`. |
| `from` | Optional | None | `YYYY-MM-DD`, with `date="range"` (at least one of `from` or `to` is required). |
| `to` | Optional | None | `YYYY-MM-DD`, with `date="range"` (at least one of `from` or `to` is required). |
| `priorities` | Optional | Any | `high`, `medium`, `low`, `none`. |
| `quadrants` | Optional | Any | `urgent-important`, `important`, `urgent`, `neither`. |
| `sort` | Optional | `manual` | `manual`, `date` or `priority`. With `view="completed"`, `manual` puts the newest completed first. |
| `detail` | Optional | `short` | `short` or `detailed`. |
| `limit` | Optional | 25 | 1 to 100. |
| `cursor` | Optional | First page | `nextCursor` from the page before. |

The answer has `items`, `hasMore`, `nextCursor`, `truncated` and, when cut, `truncationHint`.

In `detail="short"`, every item has `id`, `title`, `status`, `listId`, `listName`, `sectionId`, `sectionName`, `parentId`, `parentTitle`, `priority`, `schedule`, `deadline`, `isOverdue`, `isRepeating` and `tags` (`key`, `label`).

`detail="detailed"` adds `plannedDurationMin`, `urgent`, `important`, `quadrant`, `subtaskCount`, `notePath`, `repeatSummary`, `currentOccurrence`, `createdAt`, `modifiedAt` and `completedAt`.

Each completed date of a repeating task is a task of its own, with status `completed` and `isRepeating` false.

`currentOccurrence` is the date of the repeat that the task stands for. It differs from `schedule` when that date was moved.

`date="today"` matches only tasks dated today and leaves out overdue tasks, while `view="today"` includes overdue tasks as well.

### `logwell_get_task`

Returns one `task`, with every field of a detailed item and these:

- subtasks (up to 100): each with `id`, `title` and `status`.
- `noteExists`: whether the linked note exists. The note's text is never read.
- `repeat`: `active`, `summary`, `currentOccurrence`, `movedFrom`, `rule` and `end`, or null. `movedFrom` is the original date and time of a moved date, and an `end` after a number of times counts the dates left.

| Field | Required | When left out | Notes |
| --- | --- | --- | --- |
| `task_id` | **Required** | | Task ID. |

## Tools that change something

These need a **Read and write** key. A **Read only** key does not list them, and a call to one is refused with `forbidden_scope`.

They share these rules:

- **One request, one step:** each request is one Undo step, named after the tool and the key, such as "Edit tasks (by Claude Code)".
- **Order:** items are done in order, so a later one sees what an earlier one did. `logwell_delete` finds everything first, so there the order does not matter.
- **All or nothing:** when one item is wrong, nothing is saved. `details.total` counts the wrong items, and `details.problems` names up to 20 of them with their place (`item`, such as `tasks[2]` or `tasks[2].subtasks[0]`), `code`, `message` and `nextStep`.
- **Dates:** send `YYYY-MM-DD`, or `YYYY-MM-DDTHH:mm` with a time. It is your own local time in 24-hour form, such as `2027-01-08T15:30`, without a zone or `Z`. The answer has a note when daylight saving skips or repeats that time.
- **Lists, sections and tags:** they must exist. An app makes new ones with `logwell_organize`.
- **Keys for chosen lists:** they change tasks and sections in those lists. Lists and tags need a key for all lists.
- **Answers:** `changed` (how many items of the request changed something), `notes` (what was adjusted, with its item), `truncated` and, when cut, `truncationHint`. Setting what is already there, such as completing a completed task, is not counted.

### The repeat rule

`logwell_create_tasks` and `logwell_update_tasks` take a `repeat` with these fields. An app never sends the time, time zone or week start of a rule: the time comes from `scheduled`.

| Field | Required | When left out | Notes |
| --- | --- | --- | --- |
| `freq` | **Required** | | `daily`, `weekly`, `monthly` or `yearly`. |
| `interval` | Optional | 1 | Every how many days, weeks, months or years, from 1 to 999. |
| `weekdays` | Optional | The weekday of the task's date | Only with `weekly`: `MO`, `TU`, `WE`, `TH`, `FR`, `SA`, `SU`. |
| `monthly` | Optional | The day of the month of the task's date | Only with `monthly`: `{ "kind": "day", "day": 15 }`, `{ "kind": "nth", "n": 2, "weekday": "TU" }` for the second Tuesday (`n` is 1 to 4, or -1 for the last), or `{ "kind": "lastDay" }`. |
| `afterCompletion` | Optional | `false` | `true` counts the next date from the day the task is completed. It takes no `weekdays`, and with `monthly` only a day of the month. |
| `end` | Optional | A new repeat never ends, a changed one keeps its end | `{ "kind": "never" }`, `{ "kind": "date", "date": "2027-06-30" }` or `{ "kind": "count", "count": 5 }`. The count is 1 to 999 and includes the date the task is on. |

### `logwell_create_tasks`

Creates tasks with their subtasks. It takes `tasks`, a required list. Each task takes these:

| Field | Required | When left out | Notes |
| --- | --- | --- | --- |
| `title` | **Required** | | Up to 500 characters, a longer one is cut. |
| `list` | Optional | Inbox | List ID or name. A key that cannot see Inbox has to name a list. Not read with `parent_id`. |
| `section` | Optional | No section | Section ID or name in that list. Not read with `parent_id`. |
| `parent_id` | Optional | A task of its own | ID of a task that gets the new one as a subtask. It is in that task's list and section. |
| `tags` | Optional | No tags | Tag keys or names. |
| `scheduled` | Optional | No date | A date, with or without a time. |
| `deadline` | Optional | No deadline | A date, with or without a time. A repeating task cannot have one. |
| `duration_min` | Optional | No duration | Minutes, from 1 to 1440. |
| `priority` | Optional | `none` | `high`, `medium`, `low` or `none`. |
| `urgent` | Optional | `false` | For the Eisenhower matrix. |
| `important` | Optional | `false` | For the Eisenhower matrix. |
| `repeat` | Optional | Does not repeat | [The repeat rule](#the-repeat-rule). It starts on its first date from `scheduled` on, or from today without it. A subtask cannot repeat. |
| `subtasks` | Optional | None | New subtasks, in order. |

A subtask takes `title` (required), `tags`, `scheduled`, `deadline`, `duration_min`, `priority`, `urgent` and `important`.

The answer also has `created`: the `id` and `title` of each new task, subtasks after their parent. `changed` does not count subtasks.

### `logwell_update_tasks`

Changes tasks. It takes `changes`, a required list. Only the fields that are passed change. Each change takes these:

| Field | Required | When left out | Notes |
| --- | --- | --- | --- |
| `task_id` | **Required** | | The task to change. |
| `title` | Optional | Stays | Up to 500 characters, a longer one is cut. |
| `list` | Optional | Stays | List ID or name. The subtasks move too. A subtask always stays in its parent's list. |
| `section` | Optional | Stays, but a move to another list clears it | Section ID or name in the task's list, or in `list`. `null` means no section. |
| `parent_id` | Optional | Stays | Makes it a subtask of this task. `null` makes it a task of its own. |
| `add_tags` | Optional | None added | Tag keys or names. |
| `remove_tags` | Optional | None removed | Tag keys or names. |
| `scheduled` | Optional | Stays | A date without a time makes the task all day, so send the time to keep it. `null` removes the date, and with it a repeat. |
| `later_dates` | Optional | `false` | With a new date on a repeating task: `true` moves every later date along, `false` only the date the task is on. |
| `deadline` | Optional | Stays | A date without a time makes it all day, so send the time to keep it. `null` removes it. A repeating task cannot have one. |
| `duration_min` | Optional | Stays | Minutes, from 1 to 1440. `null` removes it. |
| `priority` | Optional | Stays | `high`, `medium`, `low` or `none`. |
| `urgent`, `important` | Optional | Stays | For the Eisenhower matrix. |
| `repeat` | Optional | Stays | The whole new [repeat rule](#the-repeat-rule). If more than `end` changes, the task goes to the rule's first date from the date it is on, or from today without one. The task keeps its time unless `scheduled` is passed. Its deadline is removed and a completed task is opened again. A subtask cannot repeat. `null` stops the repeat and the task stays on its date. |

### `logwell_set_tasks_done`

Completes, skips or opens tasks. It takes `changes`, a required list. Each change takes these:

| Field | Required | When left out | Notes |
| --- | --- | --- | --- |
| `task_id` | **Required** | | The task. |
| `state` | **Required** | | `done`, `skipped` or `open`. |
| `occurrence_date` | Optional | | Needed for `done` and `skipped` on a repeating task: the date it is on (`currentOccurrence`), as `YYYY-MM-DD`. It differs from `schedule` when only that date was moved. |
| `include_subtasks` | Optional | `false` | `true` also completes the open subtasks. Without it, a task with open subtasks is refused. Not needed for a repeating task. |

`done` on a repeating task completes the date it is on, and the task goes to its next date. `skipped` goes to the next date without completing, and works only on a repeating task. On the last date of a repeat, both `done` and `skipped` complete the task. Before that date, when the same request is sent twice, the second one is refused, because the task has left that date.

### `logwell_organize`

Creates and renames lists, sections and tags, and moves a tag under another. It takes `changes`, a required list. Each change takes these:

| Field | Required | When left out | Notes |
| --- | --- | --- | --- |
| `action` | **Required** | | `create_list`, `rename_list`, `create_section`, `rename_section`, `create_tag` or `edit_tag`. |
| `name` | Optional | `edit_tag` keeps the name | The name to give. Every other action needs it. A tag's name is one word, without its parent. |
| `list` | Optional | | List ID or name. Needed for `rename_list` and `create_section`, and for `rename_section` when several lists have that section name. |
| `section` | Optional | | Section ID or name. Needed for `rename_section`. |
| `tag` | Optional | | Tag key or name. Needed for `edit_tag`. The tag keeps its color. |
| `parent` | Optional | A new tag is at the top level, an existing one stays | For `create_tag` and `edit_tag`: the top-level tag to put it under. `null` means the top level. A tag with child tags cannot be put under another. |

A name that is already used is refused.

### `logwell_delete`

Deletes tasks, sections, lists and tags. Tasks go to the Trash. Sections, lists and tags do not, so only Undo brings them back.

| Field | Required | When left out | Notes |
| --- | --- | --- | --- |
| `tasks` | Optional | None | Task IDs. Each goes to the Trash with its subtasks. |
| `sections` | Optional | None | Section IDs, or names that only one list has. Their tasks stay in the list, in no section. |
| `lists` | Optional | None | List IDs or names. Their sections are deleted and their tasks move to Inbox. Inbox cannot be deleted. |
| `tags` | Optional | None | Tag keys or names. They come off their tasks, and their child tags move to the top level. |

The answer also has `tasksToTrash`, `subtasksToTrash` and `tasksToInbox`.

### `logwell_undo`

Takes back the last request of this key that changed something, whole. It takes no fields.

It works only while that is the newest change in Logwell. After a newer change, by you or another key, it is refused with `rule_violation` and nothing is undone. It is also refused when an item of that request changed since, for example by a sync, and then that step leaves the Undo history.

Call it again to undo the request before. The answer is `undone`, the name of the step, such as "Edit tasks (by Claude Code)".

## Errors

A tool error has `code`, `message`, `nextStep`, `retryable` and sometimes `details`.

Some requests are refused before any tool runs, without these fields:

- A wrong key (HTTP 401) or no open database (HTTP 503).
- A request from a web page or for another host name (403), another path (404), a method other than POST (405), or a body that is not JSON by its content type (415).
- A request over 64 KB (413), or an unknown tool name.

| Code | Meaning |
| --- | --- |
| `invalid_input` | A field is missing, wrong, or matches more than one thing. |
| `not_found` | It does not exist, or the key cannot see it. |
| `forbidden_scope` | A **Read only** key called a tool that changes something, or a key for chosen lists tried to change lists or tags. |
| `database_read_only` | Logwell cannot save, because the database is read-only. Follow the banner in Logwell. |
| `rule_violation` | A rule of Logwell refuses the change, or there is nothing of this key to undo. |

When a tool that changes something fails, its `message` starts with "Nothing was changed.". The refusal of a **Read only** key is the exception.

## Limits

- 25 tasks per page by default, 100 at most.
- 32 KB per answer (lists in `logwell_get_overview` stop past 20 KB). A cut answer says so. A read tool also says how to narrow it, and a tool that changes something has saved everything.
- 64 KB per request.
- 100 subtasks in `logwell_get_task`.
- 50 choices in an error.
- 20 wrong items named in an error.
- 999 open tasks in a list that syncs with TickTick. A request that would pass this is refused.
- 50 changes kept for Undo.
- 200 characters in `query`.
- 16 connections at once, and 10 seconds for a request.
- 200 recent calls kept per database in **Recent activity**.
