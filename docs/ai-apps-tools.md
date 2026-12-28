# AI apps tool reference

This is the page to look at when you want to know exactly what a connected AI app can ask Logwell. It lists each tool, its fields, errors and limits. For setup and privacy, see [Connect AI apps](ai-apps.md).

## Common rules

- **Names or IDs:**
  - **Lists and sections:** pass the ID, exact name (ignoring case), or name ignoring spaces, `-` and `_`. Two lists can share a section name, such as Calls in Work and in Home. A section literally named `"none"` needs its ID.
  - **Tags:** pass the exact tag key (ignoring case; a leading `#` or `@` is ignored, while spaces, `-` and `_` are not), or a child tag's short name alone when no other tag owns it (for duplicate short names in older files, the oldest tag owns it; pass `parent/child` for a specific tag).
  - If a name is unknown, matches more than one thing, or is not in that list, the error lists up to 50 choices your key can see.
- **Dates:** Filter dates (`from`, `to`), `occurrenceDate` and `currentOccurrence` are plain `YYYY-MM-DD` strings. Returned `schedule`, `deadline`, `movedFrom` and `recentOccurrences[].due` values are `{ "kind": "date", "date": "YYYY-MM-DD" }` or `{ "kind": "datetime", "local": "YYYY-MM-DDTHH:mm", "tz": "America/New_York" }`. `createdAt`, `modifiedAt`, `completedAt` and `resolvedAt` are UTC instants. Every successful answer includes `today`, `displayZone` and `readOnly`. Errors do not.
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

The `completed` count counts completed tasks only; it leaves out done dates of repeating tasks.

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
| `status` | Optional | `open` (`completed` for `view="completed"`) | `open`, `completed` or `all`. Done dates of repeating tasks count as completed. |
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

A done date of a repeating task is its own item, with status `completed`, no deadline and `isOverdue` false.

`date="today"` matches only tasks dated today and leaves out overdue tasks, while `view="today"` includes overdue tasks as well.

### `logwell_get_task`

Returns one `task`, with every field of a detailed item and these:

- subtasks (up to 100): each with `id`, `title` and `status`.
- `recentOccurrences`: the last 20 done or skipped dates, each with `occurrenceDate`, `status`, `resolvedAt` and `due`.
- `noteExists`: whether the linked note exists. The note's text is never read.
- `repeat`: `active`, `summary`, `currentOccurrence`, `movedFrom`, `rule` and `end`, or null.

| Field | Required | When left out | Notes |
| --- | --- | --- | --- |
| `task_id` | **Required** | | Task ID. |

## Errors

A tool error has `code`, `message`, `nextStep`, `retryable` and sometimes `details`. Only `rate_limited` is retryable.

Some requests are refused before any tool runs, without these fields:

- A wrong key (HTTP 401) or no open database (HTTP 503).
- A request from a web page or for another host name (403), another path (404), a method other than POST (405), or a body that is not JSON by its content type (415).
- A request over 64 KB (413), or an unknown tool name.

| Code | Meaning |
| --- | --- |
| `invalid_input` | A field is missing, wrong, or matches more than one thing. |
| `not_found` | It does not exist, or the key cannot see it. |
| `rate_limited` | Too many calls. Wait a minute. |
| `forbidden_scope` | The key is not allowed to use that tool. |

## Limits

- 25 tasks per page by default, 100 at most.
- 32 KB per answer (lists in `logwell_get_overview` stop past 20 KB). A cut answer says so and how to narrow it.
- 64 KB per request.
- 120 reads per minute for each key.
- 100 subtasks and 20 done or skipped dates in `logwell_get_task`.
- 50 choices in an error.
- 200 characters in `query`.
- 16 connections at once, and 10 seconds for a request.
- 200 recent calls kept per database in **Recent activity**.
