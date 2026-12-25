# AI apps tool reference

This page lists what connected AI apps can ask Logwell: each tool, its fields, errors and limits. For setup and privacy, see [Connect AI apps](ai-apps.md).

## Common rules

- **Names or IDs:** Where a tool takes a list, section or tag, give its ID or its exact name. Case does not matter. Two lists can each have a section with the same name, such as Calls in Work and in Home. If a name is unknown, matches more than one thing, or is not in that list, the error lists up to 50 choices your key can see.
- **Dates:** Filter dates (`from`, `to`) are `YYYY-MM-DD`. Returned schedules, deadlines and occurrence dates are `{ "kind": "date", "date": "YYYY-MM-DD" }` or `{ "kind": "datetime", "local": "YYYY-MM-DDTHH:mm", "tz": "America/New_York" }`. Every answer includes `today` and `displayZone`.
- **What a key sees:** Only its lists. Anything else is "not found". A tag used only in other lists is hidden, and tasks in Trash count as using a tag. A visible child tag shows its parent. Tags that no task uses are visible as long as the key can see at least one list.

## Read tools

### `logwell_get_overview`

Today's date, time zone, week start, whether the database is read only, task counts (`today`, `overdue`, `upcoming`, `completed`), lists with their sections, and tags with open counts.

| Field | Required | When left out | Notes |
| --- | --- | --- | --- |
| `list` | Optional | All lists the key sees | One list only. |

With very many lists or tags, the answer is cut (lists stop past 20 KB) and says so.

### `logwell_find_tasks`

Lists and searches tasks. All fields combine. Never reads note text.

| Field | Required | When left out | Notes |
| --- | --- | --- | --- |
| `view` | Optional | None | `today`, `upcoming`, `inbox` or `completed`. |
| `query` | Optional | None | Part of a title, up to 200 characters. |
| `list` | Optional | All lists the key sees | List ID or name. |
| `section` | Optional | Any section | `"none"` or `null`, section ID or name. Without `list`, the name must exist in only one list. |
| `tag` | Optional | Any tag | Child tags are included. |
| `status` | Optional | `open` (`completed` for `view="completed"`) | `open`, `completed` or `all`. Done dates of repeating tasks count as completed. |
| `date` | Optional | `any` | `any`, `overdue`, `today`, `next7`, `this_week`, `none` or `range`. |
| `from` | Optional | None | `YYYY-MM-DD`, with `date="range"` (at least one of `from` or `to` is required). |
| `to` | Optional | None | `YYYY-MM-DD`, with `date="range"` (at least one of `from` or `to` is required). |
| `priorities` | Optional | Any | `high`, `medium`, `low`, `none`. |
| `quadrants` | Optional | Any | `urgent-important`, `important`, `urgent`, `neither`. |
| `sort` | Optional | `manual` | `manual`, `date` or `priority`. |
| `detail` | Optional | `short` | `detailed` adds duration, urgent and important, quadrant, subtask count, note path, repeat summary, current occurrence and timestamps. |
| `limit` | Optional | 25 | 1 to 100. |
| `cursor` | Optional | First page | `nextCursor` from the page before. |

Each task comes with its list, section and parent names next to their IDs.

### `logwell_get_task`

One task with its names, schedule, repeat, subtasks (up to 100), the last 20 done or skipped dates, and the linked note's path and whether it exists. Never the note's text.

| Field | Required | When left out | Notes |
| --- | --- | --- | --- |
| `task_id` | **Required** | | Task ID. |

## Errors

Each error has a code, a plain message and what to do next.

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
- 200 recent calls kept per database in **Recent activity**.
