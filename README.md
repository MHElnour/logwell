# Logwell

[![Latest release](https://img.shields.io/github/v/release/MHElnour/logwell?label=release)](https://github.com/MHElnour/logwell/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/MHElnour/logwell/ci.yml?branch=main&label=build)](https://github.com/MHElnour/logwell/actions/workflows/ci.yml?query=branch%3Amain)
[![Downloads](https://img.shields.io/github/downloads/MHElnour/logwell/main.js?label=downloads&displayAssetName=false)](https://github.com/MHElnour/logwell/releases)
[![GPL-3.0 license](https://img.shields.io/github/license/MHElnour/logwell?label=license)](LICENSE)

<img src="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/logwell.webp" alt="A tour of Logwell: Today, Quick Add, the calendar, the matrix, a board, the focus timer, habits and a task block in a note">

> [!NOTE]
> AI was used throughout the development of Logwell, for the code, the tests and the documentation. Logwell is not entirely my own creation.

Logwell is a task manager for Obsidian. It brings tasks, a calendar, an Eisenhower matrix, a focus timer and habits into one tab, and keeps all of it in one database file in your vault.

It is for people who plan their days in Obsidian and want their tasks next to their notes.

## Easy to understand

- A task is open or completed. There is no other status.
- A title is enough to add a task. Dates, tags and the rest can wait.
- You do not need a note for each task. You can link one when you want room to write.
- You can type a task as a sentence, and Logwell finds the date, list, tags and priority in it.
- Most changes can be undone.
- Your database is one plain text file that you can sync, and Logwell keeps backups of it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/today-dark.png">
  <img src="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/today-light.png" alt="The Today view with lists, nested tags, overdue tasks and today's tasks">
</picture>

Logwell needs Obsidian 1.13.0 or newer. It also opens on phones and tablets, where it is new and still made for a larger screen: see [Phones and tablets](https://github.com/MHElnour/logwell/blob/main/docs/getting-started.md#phones-and-tablets).

## Install

Logwell is in Obsidian's community plugin directory.

1. In Obsidian, open Settings, then Community plugins. Turn on community plugins if they are off.
2. Choose **Browse**, search for **Logwell** and choose **Install**, then **Enable**.
3. Choose **Create database** in the notice that appears, pick a folder and choose **Create**.

You can also open [Logwell in the plugin directory](https://obsidian.md/plugins?id=logwell) and install it from there.

[Getting started](https://github.com/MHElnour/logwell/blob/main/docs/getting-started.md) walks you through these steps and your first task.

## What you can do

- [Tasks](https://github.com/MHElnour/logwell/blob/main/docs/tasks.md) with dates, times, deadlines, durations, priorities, subtasks and a linked description note.
- [Quick Add](https://github.com/MHElnour/logwell/blob/main/docs/quick-add.md) reads a line such as `Pay rent friday @Home #errands !1` as you type.
- [Lists, sections and tags](https://github.com/MHElnour/logwell/blob/main/docs/lists-and-tags.md), with nested tags and a [board](https://github.com/MHElnour/logwell/blob/main/docs/board.md) of columns.
- [Views](https://github.com/MHElnour/logwell/blob/main/docs/views.md): Today, Upcoming, Inbox, Completed and Trash, with sorting, grouping and search.
- [Repeating tasks](https://github.com/MHElnour/logwell/blob/main/docs/repeating-tasks.md) that move to their next date and leave a completed task for each date you finish.
- A [calendar](https://github.com/MHElnour/logwell/blob/main/docs/calendar.md) with week and month views, where you drag tasks to reschedule them.
- An [Eisenhower matrix](https://github.com/MHElnour/logwell/blob/main/docs/matrix.md) that sorts tasks by urgency and importance.
- [Focus](https://github.com/MHElnour/logwell/blob/main/docs/focus.md): timed rounds with breaks, and a [record](https://github.com/MHElnour/logwell/blob/main/docs/focus-record.md) of your rounds.
- [Habits](https://github.com/MHElnour/logwell/blob/main/docs/habits.md) with check-ins, streaks, goals and [reminders](https://github.com/MHElnour/logwell/blob/main/docs/habit-reminders.md).
- A [task block](https://github.com/MHElnour/logwell/blob/main/docs/dashboard-block.md) that shows a live list of tasks inside any note.
- Optional [TickTick sync](https://github.com/MHElnour/logwell/blob/main/docs/ticktick-sync.md), off until you turn it on. See [Privacy](https://github.com/MHElnour/logwell/blob/main/docs/privacy.md).
- Optional [calendar sync](https://github.com/MHElnour/logwell/blob/main/docs/calendar-sync.md) (beta) with iCloud, Nextcloud and other CalDAV calendars. Computers only, off until you connect one.
- Optional [AI app connection](https://github.com/MHElnour/logwell/blob/main/docs/ai-apps.md): AI apps on your computer can read your tasks, and change them with a key that allows it. Desktop only, off by default. Its **Download extension** button opens a file from GitHub in your browser.

## A closer look

### [Quick Add](https://github.com/MHElnour/logwell/blob/main/docs/quick-add.md)

Type a task as one sentence; Logwell reads the date, time, repeat, list, tags, priority and duration as you type.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/quick-add-dark.png">
  <img src="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/quick-add-light.png" alt="Quick Add reading a date, a list, a tag and a priority from one line">
</picture>

### [Calendar](https://github.com/MHElnour/logwell/blob/main/docs/calendar.md)

See your week or month at a glance and drag tasks to another day or time to reschedule them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/calendar-dark.png">
  <img src="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/calendar-light.png" alt="The week view of the calendar with timed tasks, an all-day row and the current time line">
</picture>

### [Eisenhower matrix](https://github.com/MHElnour/logwell/blob/main/docs/matrix.md)

Sort tasks into four quadrants by urgency and importance, and decide what to do first.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/matrix-dark.png">
  <img src="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/matrix-light.png" alt="The Eisenhower matrix with tasks in four quadrants">
</picture>

### [Board](https://github.com/MHElnour/logwell/blob/main/docs/board.md)

Show any list as columns for its sections and drag tasks between them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/board-dark.png">
  <img src="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/board-light.png" alt="The Home list shown as a board with columns for No section, House and Garden">
</picture>

### [Focus](https://github.com/MHElnour/logwell/blob/main/docs/focus.md)

Work in timed rounds with breaks, tied to a task, and keep a record of your rounds.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/focus-dark.png">
  <img src="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/focus-light.png" alt="The focus timer running on Quarterly report with the record of past rounds">
</picture>

### [Habits](https://github.com/MHElnour/logwell/blob/main/docs/habits.md)

Check in on daily or weekly habits and follow your streaks, goals and history.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/habits-dark.png">
  <img src="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/habits-light.png" alt="Habits with the week strip, six habits grouped by time of day and the detail pane for Stretch">
</picture>

### [Task block](https://github.com/MHElnour/logwell/blob/main/docs/dashboard-block.md)

Put a live list of tasks inside any note with a `logwell` code block, one filter per line:

````markdown
```logwell
list: Work
section: Planning
scheduled: this week
```
````

See [Choose which tasks to show](https://github.com/MHElnour/logwell/blob/main/docs/dashboard-block.md#choose-which-tasks-to-show) for the full list of filters.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/task-block-dark.png">
  <img src="https://raw.githubusercontent.com/MHElnour/logwell/main/docs/images/showcase/task-block-light.png" alt="A task block showing a live list of tasks">
</picture>

## Privacy and network use

Your tasks stay in your vault, in one plain text file. Logwell sends nothing by default and has no analytics or update checks.

Only three features you turn on use the network: TickTick sync connects to `api.ticktick.com`, calendar sync connects to your calendar server, and the AI app connection listens on `127.0.0.1` on your computer. A cloud AI app sends what it reads to its provider. See [Privacy](https://github.com/MHElnour/logwell/blob/main/docs/privacy.md) and [Your data](https://github.com/MHElnour/logwell/blob/main/docs/your-data.md).

## Help

- [Documentation](https://github.com/MHElnour/logwell/blob/main/docs/README.md): every page, from first steps to reference.
- [Troubleshooting](https://github.com/MHElnour/logwell/blob/main/docs/troubleshooting.md): what to do when something does not work.
- [Release notes](https://github.com/MHElnour/logwell/blob/main/docs/releases/README.md): what changed in each release.
- [Issues](https://github.com/MHElnour/logwell/issues): report a bug or suggest an idea.

## Contributing

Logwell is a personal project, and I don't accept code contributions.

## License

Copyright (C) 2026 MHElnour

Logwell is free and open source under the [GNU General Public License, version 3](https://github.com/MHElnour/logwell/blob/main/LICENSE). Whoever shares a changed version must share its code under the same license. Versions up to 0.8.0 were released under the MIT License.
