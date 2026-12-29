# Focus

Focus helps you stay with one thing by working in timed rounds with short breaks in between. You start a focus set, and Logwell runs the rounds and breaks for you, with a task or without one.

Open the page with **Focus** at the top of the sidebar (or the bottom bar on phones), or with the command **Open focus**. To look at your saved rounds, or to learn what happens after a crash, see [Focus record](focus-record.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/focus-dark.png">
  <img src="images/focus-light.png" alt="The Focus page with a running timer on Quarterly report showing 17:45 remaining on the left, and the overview and focus record on the right">
</picture>

## Start a focus set

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/focus-start-dark.png">
  <img src="images/focus-start-light.png" alt="The Focus page before a set starts: the ready timer, the Start focus button and the Rounds, Focus, Break and Long break settings">
</picture>

A set is a number of focus rounds, with a break after each one except the last. Before you start, you can fit its length to your day with the minus and plus buttons under the timer:

| Setting | What it does | Default |
| --- | --- | --- |
| Rounds | The number of focus rounds, from 1 to 8. | 4 |
| Focus | The length of a focus round, from 1 to 180 minutes. | 25 |
| Break | The length of a short break, from 1 to 60 minutes. | 5 |
| Long break | The break after round 4, used only in sets of more than four rounds. From 1 to 60 minutes. | 15 |

Logwell remembers these values for your next set. Click **Start focus**.

From then on the set runs by itself, and each break and next round starts on its own. After the last round the page shows a summary such as "4 rounds · 1h 40m focused". **Start again** begins a new set with the same values and no task.

Only one timer runs at a time. If you start focus on the task that already runs, Logwell says "A focus timer is running" and offers **Go to running timer**.

## Control a running set

You can pause, shorten or end a set while it runs:

| Button | When | What it does |
| --- | --- | --- |
| **Pause** and **Resume** | Any time in a set | Stop and restart the clock. Paused time is not counted. |
| **Finish** | In a focus round | Ends the round at once as completed, with the time you focused, and moves on to the break or ends the set. |
| **Skip break** | In a break | Ends the break and starts the next round. |
| **Stop** | Any time in a set | Ends the whole set. A focus round in progress is saved as stopped. |

The commands **Pause or resume focus** and **Stop focus** do the same from anywhere. See [Settings and commands](settings-and-commands.md).

A focus round is saved when it ends, whether it runs to the end or you end it with **Finish** or **Stop**. Very short rounds are the exception. Finishing a round never completes the task, so complete it yourself when the work is done.

### Rounds under a minute

By default, a round that you end with **Stop** or **Finish** after less than a minute is not saved. A notice says "Focus under a minute was not saved" and has **Undo**, which saves it after all.

**Finish** on the last round of a set is kept when the set already has a saved round. To save every round, turn off **Skip focus rounds under a minute** in the settings.

## Focus on a task

Choose a task if you want to know later how long it took. Click the **Focus on** card above the timer and type part of the title to find it, or start focus from the task itself:

- the **Start focus** button at the bottom of the task's details,
- **Start focus** in the task's row menu,
- the command **Start focus on selected task**, which needs a selected task and otherwise says "Select a task first."

The card offers every open task, subtasks too, each with its list. A subtask shows its parent in front of its title. Choose a task with the arrow keys and Enter, or click it. **No task** is at the top while the search is empty.

When a task is picked or running, the card also shows its planned duration and the time focused on it so far. The card goes back to **No task** when a set ends, and when you complete or delete the task you picked before starting.

Each saved round counts toward its task, and the task's rows and details show the time focused. Time on a subtask counts toward the subtask only.

### Change the task during a round

If your work moves to something else, pick another task in the **Focus on** card, or start focus on that task. During a focus round, Logwell asks under "Change the focus task":

- **Split** saves the time so far on the current task and continues the round on the other one, with the time that is left.
- **Reassign** moves the whole round to the other task.
- **Cancel** changes nothing.

In a break, Logwell does not ask. The task you pick is the task of the next round.

## Follow the timer in the status bar

On desktop you can watch the timer while you work in your notes. The status bar shows it, for example "◎ 18:42 · Round 2 of 4 · Pay rent". In a break it adds "Short break" or "Long break", and a paused timer adds "(paused)".

Click it, or press Enter or Space on it, to open the Focus page. It is hidden when no set runs.

## Hear and see when a phase ends

So that you do not have to watch the clock, Logwell plays a short sound when a focus round starts, when a break starts and when a set ends.

When a break starts, a notice says that the focus is done and it is time for a break. When a set ends, a notice starts with "Focus set done" and gives the rounds and the time.

When Obsidian is in the background, Logwell also sends a system notification if you allowed it. It asks for that permission once, the first time you start a set.

Choose the sound with **Sound theme** and **Sound volume**, and hear it with **Play**. See [Settings and commands](settings-and-commands.md).
