# Focus record

The focus record is where you look back at the rounds you saved on the [Focus](focus.md) page. You can fix a round's task, delete a round, and decide what happens to a timer that a crash or sleep interrupted.

## See where your time went

The **Overview**, at the top of the right column of the Focus page, shows **Today** and **All time**, each with the time focused and the number of pomos. Today's focused time also appears next to the **Focus** title.

A pomo is a completed focus round with at least one minute of focus. A round you end with **Finish** counts too, with its real minutes. Stopped, split and recovered rounds add to the time focused but are not pomos.

Below it, the **Focus record** lists your history by day, newest day first. Each day shows its total, and its focus sets hang on one line, each with a dot in the color of how it ended.

- The first line of a set shows what you worked on (the task, "No task", or "Several tasks") and the set's total.
- The second line shows one dot for each kind of round the set has, how far the set got, such as "3/4 rounds", its time range and how it ended: done, stopped, recovered or in progress. Hover over it to see the full count and, when stopped, which round it stopped after.

Sets start closed, so click one to see its rounds. The set that is running starts open. **Show more** loads older rounds.

Inside a set are its rounds, each with its time range, its length and its status:

- **Completed**: the round ran to its end.
- **Finished early**: you ended it with **Finish** before its planned length.
- **Stopped early**: you ended it with **Stop**.
- **Split to another task**: the part before a **Split**.
- **Recovered**: the timer was interrupted during the round. See [Recover the timer after a crash or sleep](#recover-the-timer-after-a-crash-or-sleep) below.

A colored dot repeats the status (green for completed, blue for finished early, orange for stopped or split, purple for recovered), with a legend at the bottom. When the rounds of a set have different tasks, each round shows its own. A round whose task you deleted shows the task's name with "(deleted)".

## Fix or delete a round

If a round went to the wrong task, or should not be there, click its three-dot button, labelled "Actions for round" with its number and time:

- **Assign to task…** gives a round with no task a task.
- **Change task…** and **Remove task** change or clear the task of a round that has one.
- **Delete record** removes the round.

To find the task, type part of its title. Subtasks are offered too, each with its parent in front.

Each change shows a notice with **Undo**, and the totals follow. The menu is not shown while the database is read-only.

## Recover the timer after a crash or sleep

A closed or sleeping computer does not have to cost you the round. While a timer runs, Logwell saves it on this device about every 15 seconds.

If Obsidian closes, restarts or crashes while the timer runs, or the computer sleeps for more than about a minute and a half, Logwell cannot know what happened in between. The next time it runs, the timer is paused and a window titled "Focus timer was interrupted" asks what to do. A timer you had paused yourself just stays paused.

- **Resume** continues the round from where it stopped.
- **Finish** saves the round up to the last moment Logwell saw it, as Recovered, and ends the set.
- **Discard** drops the round and the rest of the set at once. The notice has **Undo**, which brings the timer and the question back.
- **Decide later** closes the window and keeps the timer paused.

**Discard** saves nothing of the interrupted round. Rounds saved earlier stay in the record.

The interrupted round is not saved until you choose. While the question waits, a banner on the Focus page offers **Resume**, **Finish** and **Discard**. They do the same as in the window.

The status bar adds "Needs your answer". Clicking the status bar, **Open focus** and **Pause or resume focus** show the window again.

The time in between is not counted at first. In the focus record it shows under the round with its length, such as "+5m unobserved, not counted", with **Include** and **Exclude** buttons. **Include** adds it to the round's time, and you can change your mind at any time.

If Logwell saved the round just before Obsidian closed, it says so and ends the set.

### Where the timer is kept

The running timer stays on the device where you started it, with the database it belongs to. It is not in the database, so another computer does not show it.

If the database file is replaced while the timer runs, for example when you put back a damaged file outside Obsidian, the timer stays with the database that is open now.

If this device cannot save the timer, for example because its storage is full, a notice says so once. The timer keeps running, but a restart loses the current round. Saved rounds are in the database and sync with it. See [Your data](your-data.md).
