# TickTick sync

If you also use TickTick, sync keeps the lists you choose in step with it, both ways. A change on one side reaches the other, and that includes deleting a task. It stays off until you add a TickTick token and turn it on for a device. See [Connections and privacy](#connections-and-privacy) for what is sent.

## What syncs

Only the lists you link are synced. In those lists, these go both ways: title, list, section, subtask parent, priority, open or completed, tags and one date.

These do not sync:

- Urgent, important, the duration and the order stay in Logwell.
- Reminders and attachments stay in TickTick.
- Repeating tasks, on either side, and TickTick notes are not synced.
- Renaming a list or a section on one side does not rename it on the other.
- Descriptions sync only if you turn on [Description notes](#description-notes).

**Repeating tasks.** A repeating task in a linked list shows **Not synced**. When a synced task starts repeating, both copies stay, and each one is left as it is. It syncs again once neither copy repeats, and Logwell's version then replaces TickTick's. The completed tasks that a repeat leaves behind are not sent to TickTick. See [Repeating tasks](repeating-tasks.md).

**Subtasks.** A subtask moves with its parent. A subtask you move on its own to another synced list in TickTick becomes a top-level task in that list, on both sides.

**Dates.** TickTick keeps one date. Logwell sends the deadline if there is one, and otherwise the schedule. A task that comes from TickTick gets its date as both.

A date change in TickTick replaces the date that Logwell sent, and the schedule too when it was the same day and time. Clearing the date in TickTick clears both dates in Logwell. A time range is not kept.

**Tags.** Tags sync by name. TickTick allows each name once and nests one level deep, so a tag with a duplicate name or deeper nesting stays in Logwell only. Sync never renames, recolors or deletes a tag in TickTick.

- Deleting a tag in Logwell removes it from its tasks, and those tasks go up without it.
- Renaming a tag in Logwell renames nothing in TickTick. Its tasks go up with the new name, and the old TickTick tag stays. A TickTick task that still carries the old name brings it back to Logwell as a new tag.
- Deleting a parent tag in Logwell changes nothing in TickTick. Its child tags keep their names, so their tasks are not sent again.

## Delete and complete tasks

Deleting works across both sides, so it is good to know what happens before you start.

A task you delete in Logwell is deleted in TickTick, without a question. The same happens when you move it to a list that is not linked. A task you restore from the Trash is sent again. Sync never deletes a repeating task or a note in TickTick.

A task completed or marked won't do in TickTick is completed in Logwell.

An open task that is gone from TickTick, because you deleted it or moved it to a list that is not synced, goes to the Logwell Trash.

A completed task that you delete in TickTick stays in Logwell. If you later change it in Logwell, for example you reopen or rename it, sync finds that it is gone and moves it to the Logwell Trash.

- A task you delete in TickTick goes to the Trash at the second sync after the delete. TickTick still answers for a deleted task, so Logwell reads it twice to tell a delete from a change TickTick briefly left out of the list.
- Its subtasks that are still in TickTick, or were never sent there, stay as top-level tasks.
- A task that TickTick leaves out of a list but still has, unchanged since the last sync, is not treated as deleted.
- Logwell checks missing tasks a few dozen at a time and only acts on tasks it could not find in any linked list, so a large change can take a few syncs.

Fewer than 5 missing tasks in one list move to the Trash without asking, unless the TickTick list comes back empty.

For 5 or more in one list, or an empty TickTick list, a window asks first. It lists only tasks Logwell checked and could not find. While a list still has tasks to check, nothing moves without asking, and an emptied list asks only once every task is checked.

- **Move to trash** moves them, with **Undo**.
- **Keep** keeps them in Logwell only, marked **Not synced**. For an emptied list, it unlinks the list.
- Closing the window decides nothing.

## Change a task on both sides

If you change different fields on each side, both changes apply. A TickTick change that Logwell cannot take, such as a column of the list you just moved the task out of, is skipped, and the task's other TickTick changes still apply.

If you change the same field on both sides, Logwell keeps its value and writes it to TickTick. TickTick's version becomes a separate task such as "Pay rent (TickTick)". An open copy is sent to TickTick too, so you see it on both sides.

Keep one of the two tasks and delete the other. If TickTick's version was completed, the separate task is completed too and stays in Logwell only.

A tip: change synced tasks in one place, such as TickTick. Both sides stay editable.

## Set up sync

1. In the TickTick web app, open your avatar, then Settings, then Account, then API Token. Create a token and copy it.
2. In Obsidian, open Settings, then Logwell, and find the **TickTick sync** group.
3. In **TickTick token**, choose or create a secret that holds the token. Obsidian keeps it in its secret storage, never in your vault.
4. Turn on **Sync with TickTick on this device**.

Turn sync on for one device only. Edits from your other devices still reach TickTick through it, because they reach the database first.

While sync is on, the group shows the last sync with a **Sync now** button, and each linked list with **Unlink**. See [Settings and commands](settings-and-commands.md#ticktick-sync) for every setting.

## Link a list

Before the first sync, Logwell takes a backup ("Before first TickTick sync" under Backups on the Data page).

Nothing is matched between the two sides. If one side is empty, it is filled from the other. If both have tasks, a task that is on both sides appears twice. Delete the copy you don't want, and the delete syncs.

Only open tasks are copied in this first sync.

1. Right-click a list in the sidebar (Inbox too) and choose **Sync with TickTick…**.
2. Pick a TickTick list, or **Create "Work" in TickTick**, and choose **Continue**. Note lists and lists already linked are greyed out.
3. A preview shows how many open tasks go each way. Choose **Sync**, or **Back** to pick again.

A linked list shows a sync icon in the sidebar and a line under its title: "Synced with TickTick · Last sync 2 minutes ago".

## Stop syncing a list

You can stop at any time: choose **Unlink from TickTick** in the list's menu, or **Unlink** in settings. Every task stays on both sides. If you link the same list again later, nothing is matched, so open tasks that are on both sides appear twice.

Deleting a linked list unlinks it too, and its TickTick list can be linked again. Its tasks move to the Inbox. When the Inbox is linked, the next sync moves them to the Inbox's TickTick list. When it is not linked, the next sync deletes them in TickTick. Undo of the delete links the list again.

## Description notes

With this option, the descriptions of your TickTick tasks come into your vault as notes. Sync writes only the notes it created, and never deletes or renames them. A note you link yourself is never read, changed or sent.

Turn on **Create notes from TickTick descriptions**. A synced task with a TickTick description, or a checklist with items, then gets a note in your description note folder, linked to the task.

- Your edits to the note go up about 5 seconds later, without the frontmatter, and change the description in TickTick. Links go up as their text, and embeds stay in Obsidian.
- A change in TickTick changes only the lines it touched. Your links, embeds and layout stay.
- A checklist comes down as tick boxes, such as `- [ ] Buy groceries`, which you can move anywhere in the note. Ticking, adding or removing one changes TickTick too.
- A line deleted on one side and left alone on the other stays deleted, even when both sides made the same change next to it.
- If both sides changed the same lines, your lines come first, then a line `From TickTick:` and TickTick's version. Delete the one you don't want.

If you delete or unlink one of these notes, sync stops writing it and makes no other.

## When it syncs

You do not have to do anything to keep the two sides in step:

- Your edits go up about 5 seconds after the last one.
- Logwell pulls when Obsidian opens and at the interval you set, 5 to 60 minutes.
- **Sync now**, or the command **Sync with TickTick now**, syncs at once.

A sync cannot be undone. Only **Move to trash**, described under [Delete and complete tasks](#delete-and-complete-tasks), has **Undo**.

While the database is read-only, sync waits. If the database turns read-only or Obsidian closes right after TickTick took a new task, this device remembers the task. The next sync links it to its TickTick copy instead of sending it again.

## How Logwell connects to TickTick

Logwell uses TickTick's official Open API. You create a token in TickTick's settings and give it to Logwell. The token reaches only what the Open API allows, and deleting it in TickTick cuts Logwell off at once. Logwell never asks for or stores your TickTick password.

The Open API has no "everything that changed" request. So Logwell reads open tasks and recently completed tasks list by list, and TickTick returns at most 200 completed tasks per request. Logwell handles that as follows:

- After a large burst of completions, Logwell splits the time range into smaller pieces until each answer is complete.
- When a burst cannot be split, such as hundreds of tasks completed in the same second, Logwell looks up the remaining tasks one by one over the next few syncs.
- A task missing from TickTick is looked up before anything happens to it, so nothing goes to the Trash on a guess.
- The reading part of each sync keeps within a fixed number of requests, and what is left waits for the next sync.
- Sending your changes has no such cap, and they go in batches where TickTick allows it. If TickTick answers "too many requests", the sync stops, and no background sync starts before the time TickTick asks for.

So a very large change, or sync turned off for a long time, catches up over a few syncs instead of one.

## Limits

- A synced list holds at most 999 open tasks. A list with more cannot be linked. Adding, moving in or reopening a task past that is refused, and so is deleting a list whose open tasks would take a synced Inbox past it. TickTick can still bring tasks in.
- TickTick's free plan allows 9 lists and 99 open tasks per list. Going over shows an error. Logwell cannot see your plan, so when TickTick refuses a change to a list with 99 or more open tasks, the notice names that limit as the likely cause and gives TickTick's reason.
- After 200 or more tasks of one list were completed at almost the same time, Logwell completes them over the next few syncs, a few dozen per sync beyond the first 200. Tasks deleted in TickTick wait until about five minutes after that burst.

## Connections and privacy

- **When:** While you link a list, after you edit a linked list or a note that sync created (about 5 seconds later), when Obsidian opens, at the pull interval you set (5 to 60 minutes), and when you choose **Sync now**. A device with the switch off makes no request.
- **To where:** Only `api.ticktick.com`, over HTTPS.
- **What is sent:** Your TickTick token with each request, and the fields listed in [What syncs](#what-syncs) for linked lists. Also the list, section and tag names you create there. Only with **Create notes from TickTick descriptions** on, the text of notes sync created (without frontmatter, with links as text and embeds left out).
- **What is not sent:** Other lists, habits, focus records, settings, and notes you linked yourself. Logwell also reads your TickTick list names for the link window without saving them.
- **What is kept:** What sync takes in from the linked lists (tasks, sections and tags) is saved in your database. Your token lives in Obsidian's secret storage, under a secret you choose.
- **Your token:** Logwell's settings keep only the secret's name. The token is never in your database, a backup or an export, and never appears in a notice. TickTick's own policies cover what TickTick keeps.
- **How to stop:** Turn off **Sync with TickTick on this device** to stop all requests. To remove the token, clear **TickTick token** in Logwell settings or delete the secret in Obsidian.

## Fix a sync error

When a sync fails, you see a notice. It usually names the list where the sync stopped, but the one for too many requests does not.

A problem with one list, such as a deleted or full list, stops only that list. A problem with the token or the network, or too many requests, stops the whole sync. Nothing retries in a loop, and the next try is your next edit or pull.

| Notice | What to do |
| --- | --- |
| "TickTick: too many requests. Sync will try again at the next pull." | Wait. |
| "…the API token was refused… Replace it in Settings > Logwell." | Choose **Open settings** and choose another token. |
| "…refused the change (…). It has 99 open tasks, and TickTick's free plan allows 99 per list…" | On the free plan, complete or move tasks in TickTick, then choose **Sync now**. On a paid plan, choose **Sync now** a little later. |
| "The TickTick list linked to "Work" no longer exists." | The list was deleted in TickTick. Choose **Unlink**, then link the list again if you want it synced. The other lists keep syncing, and nothing in this list changes until you unlink it. |
| "…no answer… (network error)." | Check your connection. |

See also [Troubleshooting](troubleshooting.md).
