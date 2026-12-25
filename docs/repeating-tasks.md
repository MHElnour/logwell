# Repeating tasks

A repeating task, such as "Pay rent" every month, stays one task: each time you complete it, Logwell records that date and moves the task to its next date.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/repeat-dark.png">
  <img src="images/repeat-light.png" alt="Water plants selected in Today with the Custom repeat editor open, set to Weekly · Tue, Fri">
</picture>

## Make a task repeat

Type `every …` in Quick Add, such as `Pay rent every month on the 1st @Home`, or use the picker: the **Repeat** row in the add bar's date popover, the **Repeat** field under **All fields** in the **Quick add task** window, or the **Repeat** line in the details pane.

Pick **Never**, **Daily**, **Every weekday**, **Weekly**, **Monthly**, **Yearly** or **Custom…**. Weekly, Monthly and Yearly follow the task's date, which is also the first date (today if it has none). A weekly repeat on picked weekdays starts on the first of those weekdays on or after that date, so "every 2 weeks on Monday" made on a Wednesday first falls on the coming Monday. A yearly repeat on Feb 29 falls on Feb 28 in other years. Changing an existing repeat to Yearly keeps the month and day of the series' first date, which the picker shows. A task's time applies to every occurrence.

The **Repeat** line in the details shows the repeat and its end in short, such as "Every Friday · ends Mar 31". A repeating task shows a repeat icon on its row or card; hover the icon to read the rule, such as "Repeats every Fri at 16:10 · ends after 10 times".

A subtask cannot repeat, but a repeating task can have subtasks: they come back unchecked each time. A repeating task has no deadline, so Logwell removes one and says so.

## Type a repeat

Quick Add reads a fixed set of phrases. A phrase from the tables below becomes the repeat; anything else stays in the title, and an `every …` it cannot make shows "Recurrence not supported yet" and is never read as a date.

| You type | It repeats |
| --- | --- |
| `every day`, `daily`, `every morning`, `every afternoon`, `every evening`, `every night` | Daily, with no time |
| `every 3 days`, `every other day` | Every 3 days, every second day |
| `every weekday`, `every workday`, `weekdays`, `workdays` | Monday to Friday |
| `every weekend`, `weekends` | Saturday and Sunday |
| `every week`, `weekly` | Weekly, on the weekday of the first date |
| `every 2 weeks`, `every other week`, `fortnightly` | Every 2 weeks |
| `every monday`, `every mon`, `mondays` | Weekly on Monday |
| `every other monday` | Every 2 weeks on Monday |
| `every mon, wed, fri`, `every mon wed fri`, `every mon and fri`, `every mon & fri`, `weekly on mon, fri`, `weekly mon, fri`, `every week on mon, fri` | Weekly on those days (`sat` and `sun` joined by plain spaces count only when no title words follow) |
| `every mon-fri`, `every monday to friday`, `every tue-thu`, `every week on mon-fri`, `weekly mon-fri`, `weekly on mon-fri` | Weekly on every day from the first to the last, round the week: `every fri-mon` is Friday, Saturday, Sunday and Monday |
| `every 2 weeks on mon, fri`, `every 2 weeks tuesday`, `every other week on tue` | Every 2 weeks on those days |
| `every month`, `monthly` | Monthly, on the day of the first date |
| `every 3 months`, `every other month` | Every 3 months, every second month |
| `quarterly`, `every quarter` | Every 3 months |
| `every 15th`, `every month on the 15th`, `every month on 15`, `monthly on the 15th`, `monthly on day 15`, `on the 15th of every month`, `the 15th of each month` | Monthly on the 15th |
| `every last day of the month`, `monthly on the last day`, `last day of the month`, `last day of every month` | Monthly on the last day |
| `every first friday`, `every second friday`, `every third friday`, `every fourth friday`, `every last friday`, `every 1st friday`, `every 2nd friday of the month`, `last friday of the month`, `the 2nd tuesday of every month`, `the 2nd tuesday of each month` | Monthly on that weekday (`the 2nd tuesday of the month`, without `each` or `every`, stays text) |
| `every year`, `yearly`, `annually` | Yearly, on the month and day of the first date |
| `every 2 years`, `every other year` | Every 2 years |
| `every year on May 5`, `yearly on May 5`, `annually on May 5` | Yearly, starting on that date; a date with no year is its next one, so Feb 29 starts on the next leap day |

A number is written in digits, from 1 to 999: `every 0 days` and `every 1000 days` are refused, and `every two weeks` is not read. A single word such as `daily`, `weekly`, `monthly`, `yearly`, `quarterly`, `weekdays` or `mondays` repeats only when its phrase ends the text: the word alone, or followed only by its `on …`, a time, a start or an end (`Pay rent monthly on the 1st`, `Bday yearly on May 5`). So `Stretch daily` repeats, but `Daily standup` keeps its title.

Add a time with `at` right after the repeat, such as `every monday at 9am` or `daily at 7:30pm`. A time typed right before the repeat works the same: `Wake at 6am every day` repeats at 06:00. A time range there, such as `every monday at 5:30pm-6:30pm`, repeats at its start time; the rest, `-6:30pm`, stays in the title. For a bare hour from 1 to 12, such as `at 9`, Quick Add asks whether you mean 09:00 or 21:00; the repeat applies once you choose, and the task is not saved before: Enter opens the choice, and choosing saves.

Set the first and last date in the same line, after the repeat and its time, in any order:

| You type | It does |
| --- | --- |
| `starting Oct 12`, `from Oct 12`, `beginning Oct 12`, `on Oct 15` (not after a weekly form, where `on` names the days: `every week on Oct 12` only offers the date with "Use as date?"; write `every week starting Oct 12`) | Starts on that date |
| `every day Oct 12`, `every day, Oct 12`, `every month Oct 15`, `every mon, wed - Oct 12` | Starts on that date: a date right after the repeat, or after a comma or a dash, is read on its own, and the repeat keeps all its weekdays |
| `until Dec 1`, `till Dec 1`, `ending Dec 1`, `ending on Dec 1`, `ends on Dec 1`, `to Dec 1`, `through Dec 1` | Ends on that date, the last occurrence included |
| `for 5 times` | Ends after 5 times |
| `for 2 weeks`, `for 3 mondays`, `for 6 months` | Ends that many weeks, Mondays or months after the first date: the date you type, pick or the view gives, else today |
| `from Oct 12 until Dec 1`, `from Oct 12 to Dec 1`, `starting Oct 12 to Dec 1`, `starting Oct 12 ending Dec 1`, `Oct 12 to Dec 1` right after the repeat | Starts on Oct 12 and ends on Dec 1 |
| `starting Monday until Friday`, `beginning Monday to Friday` | Starts on the coming Monday and ends on the Friday after it |

A start or an end counts only after the repeat: in `Wait until Friday then call the bank every monday`, `until Friday` is read as it would be without a repeat. An end must be a date: after a repeat, `until 5pm` is only offered with "Use as date?". An end with no year that comes before the start is the next one, so `starting Dec 20 until Jan 5` ends in January; an end more than a year past the start is offered with "Use as end date?". An end that leaves no occurrence, such as `every friday until Wednesday` typed on a Monday, is refused: its chip says so, the text stays in the title, and the task cannot be saved until you fix the end or remove its chip. A count goes up to 999 times. `for …` ends a repeat only after it: `Plan meals for 7 days every sunday` keeps "for 7 days" in the title. Two bare weekdays such as `Mon-Fri` or `from Monday to Friday` after a complete repeat, as in `every day Mon-Fri`, are neither a start and an end nor the repeat's days: they stay one "Use as date?" suggestion. Write `starting Monday until Friday` for a start and an end, or `every mon-fri` for those weekdays.

Not supported yet. These show "Recurrence not supported yet" and set nothing:

- Hourly or minute repeats: `every 3 hours`.
- Several times or patterns in one task: `every monday at 9 and friday at 5`, `every 2nd and 4th tuesday`, two `every` phrases.
- Exceptions: `every day except sunday`.
- Several days of the month: `every month on the 1st and 15th`.
- A fifth weekday: `every 5th friday`, `every fifth friday`.
- A repeat with two first dates: `every year on May 5 from Oct 12`.
- A start or an end after a repeat Quick Add cannot make, or a date right after it: in `every 8 hours starting tomorrow` and `every 8 hours tomorrow`, the date sets nothing either; a date right after it is only offered with "Use as date?".

These stay plain title text: `3 times a day`, `twice a week`, `biweekly`, `bimonthly`, `each monday`, `each day`, `the 1st of the month` without `each` or `every` (write `the 1st of each month`), and a day part after a weekday (`every sunday evening` repeats on Sunday; "evening" stays text). `every monday 9am` repeats on Monday and reads `9am` as a time on its own. Counting from completion is set in the picker.

A value you pick by hand wins: the typed one is offered as a "Replace …?" chip. Without a repeat, `until Dec 1` is a deadline, a range such as `Oct 12 to Dec 1` is one suggested date, and `ending`, `starting`, `till`, `beginning` and `from` stay part of the title. Picking **Never** counts as no repeat here, so `until Dec 1` is then a deadline. If you picked a repeat in the picker, a typed `until` date ends it (`for …` stays text), and an end that leaves the picked repeat no occurrence is refused the same way; when the picked repeat already has an end, the typed one is offered as a replacement. The title keeps everything that was not read, with no stray comma: `Read every day, 20 pages` becomes "Read 20 pages".

## Set a custom repeat

Choose **Custom…** in the picker:

1. Choose **Day**, **Week**, **Month** or **Year**.
2. **Every**: type a number from 1 to 999, or change it with the minus and plus buttons or the arrow keys. Years repeat on the month and day of the task's date; for a task that already repeats, the month and day of the series' first date.
3. For weeks, pick the weekdays. With none picked, the repeat follows the weekday of the task's date, which has a ring. For months, choose the day's number, such as **On the 23rd** (from the 29th on, a shorter month uses its last day), a weekday, such as **On the 4th Wednesday**, or **On the last day**.
4. **Count from when I complete it**: see below.
5. **Never ends**, **Ends on** a date or **Ends after** 1 to 999 times. For the date, pick a day or type it, such as "Mar 31", and press Enter.

The last line shows the repeat in words and its next dates, such as "Weekly · Mon, Thu" and "Next Dec 24, 28, 31 …". When the repeat ends later than the dates shown, its last date follows the dots, as in "Next Dec 23, 24, 25 … Mar 31". For a repeat that counts from completion, it shows the next date as if you complete the task today, such as "If done today, next Jan 6, 2027".

In Quick Add the editor opens with an end you typed, such as `until Dec 1`. That end holds as long as you give no other one here.

Choose **Done** to save. **Done** is off, and the last line says why, while a value is missing or the repeat would end before its first date. The arrow at the top goes back to the list, and from **End date** to the editor; the arrow and Escape change nothing.

Weeks begin on the **Week starts on** [setting](settings-and-commands.md) in force when you make the repeat.

## Count from when you complete it

By default the schedule is fixed: "every Monday" stays on Mondays however late you finish. With **Count from when I complete it**, the next date counts from the day you finish. With every 3 days, finishing on Oct 5 gives Oct 8, and finishing late on Oct 10 gives Oct 13. A skip counts from the day you skip. It has no fixed days: the weekdays and the days of the month are faded while it is on, and picking one turns it off.

## End a repeat

**Ends on** allows occurrences up to that date. **Ends after** a number of times counts completed, skipped and missed dates: with 3 times, the third date is the last one even if you missed the first two. If you [move the task and all later dates](#move-this-and-all-later-dates) to another day, the dates you missed before that no longer count. At the end, the task is completed and the notice says "The series has ended." Logwell also completes series with no dates left, on open and hourly; the last date has no next one, so it stays overdue until you complete or skip it.

## Complete or skip an occurrence

Tick the checkbox, press Cmd+Enter (Ctrl+Enter) on the row, or choose **Complete** in the row menu. The task moves to its next date.

A task whose repeat has ended but which is still open, after an edit of the database file or a sync, shows no repeat icon and completes like any other task, from its row, its menu or a task block.

**Skip this occurrence** in the row menu records the date as skipped. Every notice has an Undo button.

Complete and Skip act on the date the row shows. If you tick a row just after midnight that still shows yesterday, yesterday is completed.

## Miss a date

A date you leave open does not hold the task back. When the next date arrives, at midnight, the task moves to it and the earlier one is missed:

- A daily task always shows today, even after a week away.
- A task that repeats every Friday stays overdue until the next Friday, then shows that Friday.
- A task with a time also moves at midnight, not at its time.

A missed date is not recorded as completed or skipped, and the calendar shows it as missed. The last date of a repeat has no next one, so it stays overdue.

A repeat that counts from completion never misses a date: its one date stays overdue until you complete or skip it, even if you change the number of days. If you change it to a repeat on fixed dates, the open date is missed when the first of those arrives.

Subtasks checked for a missed date are unchecked for the new one. This happens when the database opens and once an hour, so shortly after midnight they can still show checked.

To complete a missed date later, click it in the calendar and tick the checkbox at the top of the details.

## Open one day of a repeating task

Click a day in the [calendar](calendar.md), or a completed day in the **Completed** group, to open the details on that day. Under **This day** you see the day, its time if it has one, and its state, such as "Mon, Dec 21 18:00 · Done". The state is **Done**, **Skipped**, **Missed**, **Coming up**, or **Not due** for a day that only shows because it has a note. The current day says **Today**, **Tomorrow** or **Yesterday**, or only its date. A day you moved also says where it was, such as "Moved from Thu, Dec 31".

Beside it are the actions for that day:

- **Move…**, on the current day and the coming ones, moves it. **Move back** returns a day you moved. See [Move a repeating task to another day](#move-a-repeating-task-to-another-day).
- **Back to Today**, or **Back to** and the date the task is on, such as **Back to Thu, Dec 24**, returns to the current day.

The checkbox at the top of the details acts on the day you see:

- On the current day or a missed day, it completes that day.
- On a done day, it reopens that day.
- On a coming day, a skipped day or a day that is not due, it does nothing.

The title, the property lines and everything else belong to the task, whichever day you see.

## Keep a note for each day

Each day of a repeating task has its own linked note, such as the training log of that day. Open the day and choose **Link existing note**. **Open note**, **Change** and **Unlink** work as for [any task](tasks.md#link-a-description-note), and act only on that day.

- A new day starts without a note, and there is no note for all days together.
- You link a note that already exists; there is no **Create description note** for a day.
- The note stays on its day when you complete, skip or miss it, and when you change the repeat. A day the repeat no longer falls on still shows in the calendar as long as it has a note. A skipped day is hidden there, with or without one.
- Lists, search and task blocks use the note of the current day; a completed day uses its own.
- A page icon marks a day with a note in the calendar and on its row under **Completed**. On that row the icon is a button that opens the note.
- When you make a task repeat, its note goes to its current day.

## Change or stop a repeat

**Edit repeat…** in the row menu opens the picker in the details pane. A change applies from today; the days you completed keep the day and time they had. **Never** turns the task into a plain task on its current date, with the note of that day. The days you completed stay in the calendar and under **Completed** as they were and can no longer be reopened; other days with a note stay in the calendar.

**Stop repeating** asks you to confirm, then completes the task, keeping its history. The days you completed can no longer be reopened on their own. Reopening the task makes it repeat again.

## Move a repeating task to another day

You can move one date, or that date and every later one. There are four ways:

- Click **Scheduled** in the details pane and choose **Today**, **Tomorrow**, **Next week** or **Tonight**, or enter another date or time and choose **OK**. Escape drops what you entered.
- Choose **Schedule for today**, **Schedule for tomorrow** or **Schedule for next week** in the row menu.
- Drag the task in a list, on a board or in the [calendar](calendar.md#move-a-task-to-another-day-or-time).
- [Open the day](#open-one-day-of-a-repeating-task) and choose **Move…**, enter the new date (and time, if it has one) and choose **Move**. Nothing changes without **Move**.

When you move the current date, Logwell asks what to move:

- **Only this date**: the repeat stays as it is. "Gym" on Thursday goes to Wednesday this week, and the next one is on Thursday again.
- **This and all later dates**: the repeat starts again on the new day. The question names the new repeat, such as "Repeats every Wed from Wed, Dec 30."

**Cancel** or Escape changes nothing, also when a drop would have changed the list or the section too. A choice that is not possible is off and says why. When neither is possible, a notice says why instead. A repeat that counts from completion does not ask when both choices come to the same. Every move has an Undo button.

A coming date always moves alone, so Logwell does not ask. A completed, skipped or missed day cannot be moved.

### Move only one date

A date can move to a day after the date before it and before the next one. Outside that, Logwell says why, such as "Not possible: the next one is on Dec 31." The same day at another time is always possible.

A moved date shows an arrow on its row or card and in the calendar, and the details say where it was: "Moved from Thu, Dec 31". It stays the same date of the repeat: its note and its checkbox go with it. **Move back** in the details returns it to its own day and time. Changing the rule of the repeat also puts coming dates you moved back on their days.

### Move this and all later dates

A repeat on picked weekdays moves the current weekday to the new one: "every Monday" moved to a Wednesday becomes every Wednesday, and Monday and Friday become Wednesday and Friday. If the new day is already one of the picked weekdays, the weekdays stay as they are. A repeat on a day of the month moves to the new day in the same way; one on the 31st, moved to the last day of a shorter month, stays on the 31st.

The repeat starts again on the new day: the dates you missed before it are gone from the calendar and no longer count toward an end after a number of times. The days you completed keep the day and time they had and can no longer be reopened. An end date that leaves no occurrence is removed.

Changing only the time keeps the series where it is: the new time applies from the current date on, and an end after a number of times still counts the dates before it. For a repeat that counts from completion, a new time restarts the series on the current date.

### What is not possible

You cannot clear the date of a repeating task, or move it to a day you already completed or skipped. A repeat that has ended, after **Stop repeating** or at its end, cannot get a new date: reopen the task first.

## Review and reopen past occurrences

Each completed occurrence adds a row to the Completed group of the task's views. Click it to open the details on that day, or right-click it for **Open details** or **Reopen**, which makes the date due again and reopens a series that record had ended. Skipped occurrences are not listed. See [Views](views.md).

When you reopen an earlier date, today comes first if it is still open: the task shows the reopened date once today is done. If you reopen several, the newest comes first. A reopened date you leave open is missed again when the next date arrives, unless you had already completed or skipped that one. A date before the series' start, or one the repeat no longer falls on after you changed it, cannot be reopened. In a repeat that counts from completion, reopening a day before the latest one only removes it from the history.

## In lists and the calendar

**Today** lists the task while its current date is today or earlier, and **Upcoming** lists it once. The [matrix](matrix.md) uses its current date. The [calendar](calendar.md) shows its occurrences: completed ones struck through, missed ones faded with a red edge, and the coming ones faded. A day you moved has an arrow in place of the repeat icon. A day with a note has a page icon after the title, and a day that only shows because it has a note is an outline without color.

## Duplicate or delete a repeating task

**Duplicate** makes a copy without history, starting on the current occurrence if that is not past, else the next date from today. It keeps the end, unless the end would come before the copy's first date: then the copy never ends. A copy of a yearly repeat on Feb 29 repeats on Feb 28, so in leap years it is one day before the original. **Delete** moves the task and its history to the Trash; deleting it for good removes both. The [CSV export](export.md) lists every done or skipped occurrence.
