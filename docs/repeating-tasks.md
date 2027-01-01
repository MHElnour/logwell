# Repeating tasks

Some things come back, such as "Pay rent" every month. A repeating task is a normal task with a repeat. It has one date at a time, and when you complete it, it moves on to the next one.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/repeat-dark.png">
  <img src="images/repeat-light.png" alt="Water plants selected in Today with the Custom repeat editor open, set to Weekly · Tue, Fri">
</picture>

## Make a task repeat

The quickest way is to [type a repeat](#type-a-repeat) in Quick Add, such as `Pay rent every month on the 1st @Home`. You can also use the picker, which you find in three places:

- The **Repeat** row of the add bar's date picker.
- The **Repeat** field under **All fields** in the **Quick add task** window.
- The **Repeat** line of the details pane.

Pick **Never**, **Daily**, **Every weekday**, **Weekly**, **Monthly**, **Yearly** or **Custom…**. The dates follow these rules:

- **Weekly**, **Monthly** and **Yearly** follow the task's date, which is also the first date. A task with no date starts from today.
- A weekly repeat on picked weekdays starts on the first of those weekdays on or after that date. "Every 2 weeks on Monday", made on a Wednesday, first falls on the coming Monday.
- A yearly repeat on Feb 29 falls on Feb 28 in other years.
- A task's time applies to every date.
- A time from another time zone keeps the weekday and the day of the month it has there. A task at Monday 23:00 in New York shows on Tuesday when your time zone is Berlin, and **Weekly** still says "on Monday".
- A first date before today makes the task overdue from the start.

The **Repeat** line in the details shows the repeat and its end in short, such as "Every Friday · ends Mar 31". A time from another time zone is named with its place wherever your time zone shows it as another time, such as "Every Monday, 23:00 New York time".

A subtask cannot repeat, but a repeating task can have subtasks. It cannot have a deadline, so Logwell removes the deadline and tells you.

## Complete or skip a date

When you have done the task, tick its checkbox. You can also press Ctrl+Enter (Cmd+Enter on Mac) on the row, or choose **Complete** in the row menu. Two things happen:

- A completed task stays on that date, with the same title, list, tags, priority and linked note.
- The repeating task moves to its next date, and its subtasks are unchecked again.

If you are not going to do it this time, choose **Skip this occurrence** in the row menu. The task moves on in the same way, but no completed task is left. Skipping also removes the task's link to a note. The note stays in your vault.

The notice after completing or skipping has an **Undo** button. When there is no next date, completing or skipping completes the task itself, its subtasks stay as they are, and the notice says "The series has ended."

## When you are late

A repeating task stays on its date and is overdue until you complete or skip it. Logwell records no missed dates.

It then moves to the next date of the repeat that is today or later. A task that repeats every Friday, completed five days late on Wednesday, moves to the Friday two days later.

If you complete a task early, it moves past that date to the one after it.

## Move a repeating task to another day

Plans change, so you can move the date the task is on, to any day. There are three ways:

- Click **Scheduled** in the details pane and choose **Today**, **Tomorrow**, **Next week** or **Tonight**, or enter another date or time and choose **OK**.
- Choose **Schedule for today**, **Schedule for tomorrow** or **Schedule for next week** in the row menu.
- Drag the task in a list, on a board or in the [calendar](calendar.md#move-a-task-to-another-day-or-time).

Logwell then asks what to move:

- **Only this date**: the repeat stays as it is. "Gym" on Thursday goes to Wednesday this week, and the next one is on Thursday again.
- **This and all later dates**: the repeat starts again on the new day. The question names the new repeat, such as "Repeats every Wed from Wed, Dec 30."

**Cancel** or Escape changes nothing, even if dropping the task would also have moved it to another list or section. Logwell does not ask when both choices give the same repeat. Every move has an **Undo** button. You cannot clear the date of a repeating task.

### Move this and all later dates

- A repeat on picked weekdays moves the current weekday to the new one. "Monday and Friday", with Monday moved to Wednesday, becomes Wednesday and Friday. If the new day is already picked, the weekdays stay as they are.
- A repeat on a day of the month moves to the new day in the same way. One on the 31st, moved to the last day of a shorter month, stays on the 31st.
- If you change only the time, the new time applies from this date on.
- A repeat from another time zone keeps the days you see and changes to your time zone. In a repeat every second week or more, a weekday can end up a day off.
- An end date that would leave no date for the repeat is removed.

## Review and reopen past dates

Each date you complete is a completed task of its own. You find it in **Completed** with the day it was for, and you can open, edit or delete it like any other task. Changes to the repeating task do not change it.

To reopen one, tick its checkbox or choose **Reopen** in its menu. It becomes a normal open task that does not repeat, beside the repeating one. The repeating task does not change. Skipped dates leave nothing to reopen.

## Change, end or stop a repeat

To change how a task repeats, choose **Edit repeat…** in the row menu. The picker opens in the details pane. The new repeat starts from the date the task is on, and the task moves to its first date from there. If you change only the end, the task stays where it is.

You can also stop the repeating:

- Pick **Never** to keep the task open on its date, without a repeat.
- Choose **Stop repeating** to complete the task. Logwell asks you to confirm first.

Your completed dates stay in **Completed** either way. A repeat also ends when you complete or skip its last date. If you reopen a task that was completed by stopping or ending its repeat, it is a normal task.

### Set an end

**Ends on** allows dates up to and including the date you choose. For a repeat whose time is from another time zone, that date is a day in that zone, so its last date can show a day earlier or later.

**Ends after** counts the dates that are left, the current one included, so the number goes down as the task moves on. Skipped dates count, and so do dates you pass over by completing late. A date you leave open stays overdue, even after the end date.

## In lists and the calendar

A repeating task sits in your lists by the date it is on. **Today** lists it while that date is today or earlier, **Upcoming** lists it once, and the [matrix](matrix.md) uses the same date. On a row or card it has a repeat icon and the rule in short, such as "every Fri"; a narrow one shows the icon alone. Hover it to read the whole rule, such as "Repeats every Fri at 16:10 · ends after 10 times".

The [calendar](calendar.md) shows the task on its date, with the repeat icon. It also shows a preview of the coming dates, faded and with a dashed edge. Click one to open the task. You cannot drag it.

Completed dates show in the calendar like other completed tasks, only when **Show completed** is on.

## Link a note to a repeating task

You link a note as for [any task](tasks.md#link-a-description-note). The note belongs to the date the task is on. When you complete that date, the note goes with the completed task, and the next date starts without one.

## Duplicate or delete a repeating task

**Duplicate** makes a copy on the same date, with the same repeat and the same number of dates left.

**Delete** moves the task and its subtasks to the Trash. Its completed dates are tasks of their own, so they stay in **Completed**.

## Type a repeat

You can write the repeat in the same line as the title. Quick Add reads a fixed set of phrases: a phrase from the tables below becomes the repeat, and anything else stays in the title.

An `every …` that Quick Add cannot make shows "Recurrence not supported yet" and is never read as a date. To count from the day you complete the task, use the picker.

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
| `every last day of the month`, `monthly on the last day`, `last day of the month`, `last day of every month`, `every month on the last day of the month`, `every month last day of month` | Monthly on the last day |
| `every first friday`, `every second friday`, `every third friday`, `every fourth friday`, `every last friday`, `every 1st friday`, `every 2nd friday of the month`, `last friday of the month`, `the 2nd tuesday of every month`, `the 2nd tuesday of each month` | Monthly on that weekday (in `the 2nd tuesday of the month`, without `each` or `every`, there is no repeat, and `tuesday` is read as a date) |
| `every year`, `yearly`, `annually` | Yearly, on the month and day of the first date |
| `every 2 years`, `every other year` | Every 2 years |
| `every year on May 5`, `yearly on May 5`, `annually on May 5` | Yearly, starting on that date; a date with no year is its next one, so Feb 29 starts on the next leap day |

Write numbers in digits, from 1 to 999. `every 0 days` and `every 1000 days` are refused, and `every two weeks` is not read.

A single word such as `daily`, `weekly`, `monthly`, `yearly`, `quarterly`, `weekdays` or `mondays` repeats only when its phrase ends the text. The word can stand alone, or be followed only by its `on …`, a time, a start or an end, as in `Pay rent monthly on the 1st` or `Bday yearly on May 5`.

So `Stretch daily` repeats, but `Daily standup` keeps its title.

### Give the repeat a time

To give a repeat a time, add `at` right after it, such as `every monday at 9am` or `daily at 7:30pm`. A time right before the repeat works too: `Wake at 6am every day` repeats at 06:00.

With a time range, such as `every monday at 5:30pm-6:30pm`, the task repeats at the start time, and `-6:30pm` stays in the title. `every monday 9am`, without `at`, repeats on Monday and reads `9am` as a time on its own.

A bare hour from 1 to 12, such as `at 9`, makes Quick Add ask whether you mean 09:00 or 21:00. The task is not saved before you choose. Press Enter to open the choice; when you choose, the task is saved.

### Give it a first and a last date

You can give the first and last date in the same line. Type them after the repeat and its time, in any order:

| You type | It does |
| --- | --- |
| `starting Oct 12`, `from Oct 12`, `beginning Oct 12`, `on Oct 15` (not after a weekly form, where `on` names the days: `every week on Oct 12` only offers the date with "Use as date?"; write `every week starting Oct 12`) | Starts on that date |
| `every day Oct 12`, `every day, Oct 12`, `every month Oct 15`, `every mon, wed - Oct 12` | Starts on that date: a date right after the repeat, or after a comma or a dash, is read on its own, and the repeat keeps all its weekdays |
| `until Dec 1`, `until end of March`, `till Dec 1`, `ending Dec 1`, `ending on Dec 1`, `ends on Dec 1`, `to Dec 1`, `through Dec 1` | Ends on that date, the last date included |
| `for 5 times` | Ends after 5 times |
| `for 2 weeks`, `for 3 mondays`, `for 6 months` | Ends that many weeks, Mondays or months after the first date: the date you type, pick or the view gives, else today |
| `from Oct 12 until Dec 1`, `from Oct 12 to Dec 1`, `starting Oct 12 to Dec 1`, `starting Oct 12 ending Dec 1`, `Oct 12 to Dec 1` right after the repeat | Starts on Oct 12 and ends on Dec 1 |
| `starting Monday until Friday`, `beginning Monday to Friday` | Starts on the coming Monday and ends on the Friday after it |

A start or an end counts only after the repeat. In `Wait until Friday then call the bank every monday`, `until Friday` is read as it would be without a repeat.

These rules apply to an end:

- It must be a date. After a repeat, `until 5pm` is only offered with "Use as date?".
- An end with no year that comes before the start means the next one, so `starting Dec 20 until Jan 5` ends in January. If that next one is more than a year after the start, it is only offered with "Use as end date?".
- A count goes up to 999 times.
- `for …` ends a repeat only when it comes after it. `Plan meals for 7 days every sunday` keeps "for 7 days" in the title.

An end that leaves no date for the repeat, such as `every friday until Wednesday` typed on a Monday, is refused. Its chip says so, and the text stays in the title. You cannot save the task until you fix the end or remove its chip.

Two bare weekdays after a complete repeat, as in `every day Mon-Fri` or `every day from Monday to Friday`, are not read as a start and an end, or as the repeat's days. They stay one "Use as date?" suggestion. Write `starting Monday until Friday` for a start and an end, or `every mon-fri` for those weekdays.

Without a repeat, the same words are read like this:

- `until Dec 1` is a deadline.
- A range such as `Oct 12 to Dec 1` sets a scheduled date and a deadline.
- `ending`, `starting`, `till`, `beginning` and `from` stay in the title, and the date after them is read as a date.

### What is not supported yet

These show "Recurrence not supported yet" and set nothing:

- Hourly or minute repeats: `every 3 hours`.
- Several times or patterns in one task: `every monday at 9 and friday at 5`, `every 2nd and 4th tuesday`, two `every` phrases.
- Exceptions: `every day except sunday`.
- Several days of the month: `every month on the 1st and 15th`.
- A fifth weekday: `every 5th friday`, `every fifth friday`.
- A repeat with two first dates: `every year on May 5 from Oct 12`.

A start or an end after such a phrase sets nothing either, as in `every 8 hours starting tomorrow`. The same goes for a date right after it, as in `every 8 hours tomorrow`, which is only offered with "Use as date?".

### Words that stay in the title

The title keeps everything that was not read, with no stray comma: `Read every day, 20 pages` becomes "Read 20 pages". These words are not read as repeats, so they stay too:

- `biweekly`, `bimonthly`, `each monday` and `each day`. Quick Add offers nothing for them.
- `3 times a day` and `twice a week`. Quick Add may offer "a day" or "a week" with "Use as date?".
- `the 1st of the month` without `each` or `every`. Quick Add may offer "the month" with "Use as date?". Write `the 1st of each month`.
- A part of the day after a weekday: `every sunday evening` repeats on Sunday, and "evening" stays in the title.

### When you picked a value by hand

A value you pick by hand wins, and the typed one is offered as a "Replace …?" chip. Picking **Never** counts as no repeat here, so `until Dec 1` is then a deadline.

If you picked a repeat in the picker, a typed `until` date ends it, but `for …` stays text. An end that leaves the picked repeat no date is refused in the same way. If the picked repeat already has an end, the typed one is offered as a replacement.

## Set a custom repeat

If none of the choices in the list fits, choose **Custom…** in the picker:

1. Choose **Day**, **Week**, **Month** or **Year**.
2. In **Every**, type a number from 1 to 999, or change it with the minus and plus buttons or the arrow keys. Years repeat on the month and day of the task's date.
3. For weeks, pick the weekdays. With none picked, the repeat follows the weekday of the task's date, which has a ring.
4. For months, choose the day's number, such as **On the 23rd**, a weekday, such as **On the 4th Wednesday** (click **4th** or **Wednesday** to change it), or **On the last day**. From the 29th on, a shorter month uses its last day.
5. Turn on **Count from when I complete it** if you want that. [See below](#count-from-when-you-complete-it).
6. Choose **Never ends**, **Ends on** a date, or **Ends after** 1 to 999 times. See [Set an end](#set-an-end). For the date, pick a day, or type it, such as "Mar 31", and press Enter.
7. Choose **Done** to save.

The last line shows the repeat in words and its next dates, such as "Weekly · Mon, Thu" and "Next Dec 24, 28, 31 …". If the repeat ends later than the dates shown, its last date follows the dots, as in "Next Dec 23, 24, 25 … Mar 31".

For a repeat that counts from completion, it shows the next date as if you complete the task today, such as "If done today, next Jan 6, 2027".

In Quick Add, the editor opens with an end you typed, such as `until Dec 1`. That end holds unless you give another one here.

While a value is missing, or the repeat would end before its first date, you cannot choose **Done**, and the last line says why. The arrow at the top goes back to the list, and from **End date** back to the editor. The arrow and Escape change nothing.

Weeks begin on the day set in **Week starts on** in [settings](settings-and-commands.md) when you make the repeat.

## Count from when you complete it

This is useful when the gap matters more than the day, for example when you water a plant every few days. Without it, the schedule is fixed: "every Monday" stays on Mondays however late you finish. With **Count from when I complete it**, the next date counts from the day you finish.

With every 3 days, finishing on Oct 5 gives Oct 8, and finishing late on Oct 10 gives Oct 13. A skip counts from the day you skip. For a task whose time is from another time zone, the day you finish is the day in that zone.

The next date is always after the one the task was on. If you finish early, Logwell adds whole intervals until it is.

This kind of repeat has no fixed days. The weekdays and the days of the month are faded while it is on, and picking one turns it off. The calendar shows no preview of its coming dates.

## Good to know

- Focus time stays with the repeating task. The completed dates have none.
- Repeating tasks are not synced with [TickTick](ticktick-sync.md).
- Repeating tasks get no event with [calendar sync](calendar-sync.md). When a task with an event starts repeating, the event is deleted.
