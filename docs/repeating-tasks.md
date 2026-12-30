# Repeating tasks

Some things come back, such as "Pay rent" every month. A repeating task stays one task: each time you complete it, Logwell records that date and moves the task to its next date.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/repeat-dark.png">
  <img src="images/repeat-light.png" alt="Water plants selected in Today with the Custom repeat editor open, set to Weekly · Tue, Fri">
</picture>

## Make a task repeat

The quickest way is to type `every …` in Quick Add, such as `Pay rent every month on the 1st @Home`. You can also use the picker, which you find in three places:

- The **Repeat** row of the add bar's date picker.
- The **Repeat** field under **All fields** in the **Quick add task** window.
- The **Repeat** line of the details pane.

Pick **Never**, **Daily**, **Every weekday**, **Weekly**, **Monthly**, **Yearly** or **Custom…**. Here is how the dates are chosen:

- **Weekly**, **Monthly** and **Yearly** follow the task's date, which is also the first date. A task with no date starts from today.
- A weekly repeat on picked weekdays starts on the first of those weekdays on or after that date. "Every 2 weeks on Monday", made on a Wednesday, first falls on the coming Monday.
- A yearly repeat on Feb 29 falls on Feb 28 in other years.
- When you change an existing repeat to **Yearly**, it keeps the month and day of the series' first date. The picker shows them.
- A task's time applies to every date.
- A time from another time zone keeps the weekday and the day of the month it has there. A task at Monday 23:00 in New York shows on Tuesday when your time zone is Berlin, and **Weekly** still says "on Monday".

The **Repeat** line in the details shows the repeat and its end in short, such as "Every Friday · ends Mar 31". On a row or card, a repeating task shows a repeat icon. Hover the icon to read the rule, such as "Repeats every Fri at 16:10 · ends after 10 times".

A time from another time zone is named with its place wherever your time zone shows it as another time: "Every Monday, 23:00 New York time" in the details, and "Repeats every Mon at 23:00 New York time" on the icon and in notices.

A subtask cannot repeat. A repeating task can have subtasks, and they come back unchecked each time. A repeating task has no deadline, so Logwell removes the deadline and tells you.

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
| `every last day of the month`, `monthly on the last day`, `last day of the month`, `last day of every month` | Monthly on the last day |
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
| `until Dec 1`, `till Dec 1`, `ending Dec 1`, `ending on Dec 1`, `ends on Dec 1`, `to Dec 1`, `through Dec 1` | Ends on that date, the last date included |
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
2. In **Every**, type a number from 1 to 999, or change it with the minus and plus buttons or the arrow keys. Years repeat on the month and day of the task's date. A task that already repeats uses the month and day of the series' first date.
3. For weeks, pick the weekdays. With none picked, the repeat follows the weekday of the task's date, which has a ring.
4. For months, choose the day's number, such as **On the 23rd**, a weekday, such as **On the 4th Wednesday**, or **On the last day**. From the 29th on, a shorter month uses its last day.
5. Turn on **Count from when I complete it** if you want that. [See below](#count-from-when-you-complete-it).
6. Choose **Never ends**, **Ends on** a date, or **Ends after** 1 to 999 times. For the date, pick a day, or type it, such as "Mar 31", and press Enter.
7. Choose **Done** to save.

The last line shows the repeat in words and its next dates, such as "Weekly · Mon, Thu" and "Next Dec 24, 28, 31 …". If the repeat ends later than the dates shown, its last date follows the dots, as in "Next Dec 23, 24, 25 … Mar 31".

For a repeat that counts from completion, it shows the next date as if you complete the task today, such as "If done today, next Jan 6, 2027".

In Quick Add, the editor opens with an end you typed, such as `until Dec 1`. That end holds unless you give another one here.

While a value is missing, or the repeat would end before its first date, you cannot choose **Done**, and the last line says why. The arrow at the top goes back to the list, and from **End date** back to the editor. The arrow and Escape change nothing.

Weeks begin on the day set in **Week starts on** in [settings](settings-and-commands.md) when you make the repeat.

## Count from when you complete it

This is useful when the gap matters more than the day, for example when you water a plant every few days. Without it, the schedule is fixed: "every Monday" stays on Mondays however late you finish. With **Count from when I complete it**, the next date counts from the day you finish.

With every 3 days, finishing on Oct 5 gives Oct 8, and finishing late on Oct 10 gives Oct 13. A skip counts from the day you skip. For a task whose time is from another time zone, the day you finish is the day in that zone.

This kind of repeat has no fixed days. The weekdays and the days of the month are faded while it is on, and picking one turns it off.

## End a repeat

**Ends on** allows dates up to and including the date you choose. For a repeat whose time is from another time zone, that date is a day in that zone, so its last date can show a day earlier or later. **Ends after** counts completed, skipped and missed dates: with 3 times, the third date is the last one, even if you missed the first two. If you [move the task and all later dates](#move-this-and-all-later-dates) to another day, the dates you missed before that no longer count.

When a repeat reaches its end, Logwell completes the task and the notice says "The series has ended." Logwell also checks when the database opens and once an hour, and completes a repeating task that has no dates left. The last date has no next one, so it stays overdue until you complete or skip it.

You can reopen an ended task to make it repeat again. If its end was already reached, the end is removed.

## Complete or skip a date

When you have done the task for this date, tick the checkbox. You can also press Ctrl+Enter (Cmd+Enter on Mac) on the row, or choose **Complete** in the row menu. The task moves to its next date.

If you are not going to do it this time, choose **Skip this occurrence** in the row menu. Logwell records the date as skipped. The notice after completing or skipping has an **Undo** button.

**Complete** and **Skip this occurrence** act on the date the row shows. If you tick a row just after midnight that still shows yesterday, Logwell completes yesterday.

Sometimes a task whose repeat has ended is still open, after a sync or a change to the database file. It shows no repeat icon and completes like any other task, from its row, its menu or a task block.

## Miss a date

A date you leave open does not hold the task back. When the next date arrives, at midnight, the task moves to it and the earlier one is missed:

- A daily task always shows today, even after a week away.
- A task that repeats every Friday stays overdue until the next Friday, then shows that Friday.
- A task with a time also moves at midnight, not at its time.

A missed date is not recorded as completed or skipped, and the calendar shows it as missed. The last date of a repeat has no next one, so it stays overdue. To complete a missed date later, click it in the calendar and tick the checkbox at the top of the details.

A repeat that counts from completion never misses a date. Its one date stays overdue until you complete or skip it, even if you change the number of days. If you change it to a repeat on fixed dates, the open date is missed when the first of those arrives.

Subtasks you checked for a missed date become unchecked for the new one. Logwell does this when the database opens and once an hour, so shortly after midnight they can still show as checked.

## Open one day of a repeating task

To look back at one day, or ahead to one, click it in the [calendar](calendar.md), or click a completed day in the **Completed** group. The details open on that day.

Under **This day** you see the day, its time if it has one, and its state, such as "Mon, Dec 21 18:00 · Done". The state is one of these:

- **Done**, **Skipped** or **Missed**.
- **Coming up**.
- **Not due**, for a day that only shows because it has a note.

The current day says **Today**, **Tomorrow** or **Yesterday**, or only its date. A day you moved also says where it was, such as "Moved from Thu, Dec 31".

Beside it are the actions for that day:

- **Move…** moves the current day or a coming one. **Move back** returns a day you moved. See [Move a repeating task to another day](#move-a-repeating-task-to-another-day).
- **Back to Today** returns to the current day. When the task is on another date, the button names it, such as **Back to Thu, Dec 24**.

The checkbox at the top of the details acts on the day you see:

- On the current day or a missed day, it completes that day.
- On a done day, it reopens that day.
- On a coming day, a skipped day or a day that is not due, it does nothing.

The title, the property lines and everything else belong to the task, whichever day you see.

## Keep a note for each day

Each day of a repeating task can have its own linked note, such as the training log of that day. Open the day and choose **Link existing note**. **Open note**, **Change** and **Unlink** work as for [any task](tasks.md#link-a-description-note), and act only on that day.

- A new day starts without a note, and there is no note for all days together.
- You link a note that already exists. There is no **Create description note** for a day.
- When you make a task repeat, its note goes to its current day.
- The note stays on its day when you complete, skip or miss it, and when you change the repeat.
- A day the repeat no longer falls on still shows in the calendar as long as it has a note. The calendar does not show a skipped day, with or without a note.
- Lists, search and task blocks use the note of the current day. A completed day uses its own.

A page icon marks a day with a note in the calendar and on its row under **Completed**. On that row, you can click the icon to open the note.

## Change or stop a repeat

To change how a task repeats, choose **Edit repeat…** in the row menu. The picker opens in the details pane. A change applies from today, and the days you completed keep the day and time they had.

If you pick **Never**, the task becomes a plain task on its current date, with the note of that day. The days you completed stay as they were in the calendar and under **Completed**, and other days with a note stay in the calendar. You can no longer reopen those completed days.

**Stop repeating** ends the series. It asks you to confirm, then completes the task and keeps its history. You can no longer reopen the completed days one by one. If you reopen the task, it repeats again.

## Move a repeating task to another day

Plans change, so you can move one date, or that date and every later one. There are four ways:

- Click **Scheduled** in the details pane and choose **Today**, **Tomorrow**, **Next week** or **Tonight**, or enter another date or time and choose **OK**. Escape drops what you entered.
- Choose **Schedule for today**, **Schedule for tomorrow** or **Schedule for next week** in the row menu.
- Drag the task in a list, on a board or in the [calendar](calendar.md#move-a-task-to-another-day-or-time).
- [Open the day](#open-one-day-of-a-repeating-task), choose **Move…**, enter the new date (and time, if it has one) and choose **Move**. Nothing changes without **Move**.

When you move the current date, Logwell asks what to move:

- **Only this date**: the repeat stays as it is. "Gym" on Thursday goes to Wednesday this week, and the next one is on Thursday again.
- **This and all later dates**: the repeat starts again on the new day. The question names the new repeat, such as "Repeats every Wed from Wed, Dec 30."

**Cancel** or Escape changes nothing, even if dropping the task would also have moved it to another list or section. A choice that is not possible is off and says why. When neither is possible, a notice says why instead. A repeat that counts from completion does not ask when both choices come to the same.

A coming date always moves alone, so Logwell does not ask. You cannot move a completed, skipped or missed day. Every move has an **Undo** button.

### Move only one date

A date can move to a day after the date before it and before the next one. Outside that range, Logwell says why, such as "Not possible: the next one is on Dec 31." You can always keep the day and change the time.

A moved date shows an arrow on its row or card and in the calendar, and the details say where it was: "Moved from Thu, Dec 31". It is still the same date of the repeat, so its note and its checkbox go with it.

**Move back** in the details returns it to its own day and time. If you change the rule of the repeat, coming dates you moved also go back to their days.

### Move this and all later dates

A repeat on picked weekdays moves the current weekday to the new one. "Every Monday" moved to a Wednesday becomes every Wednesday, and "Monday and Friday" becomes Wednesday and Friday. If the new day is already one of the picked weekdays, the weekdays stay as they are. For a repeat whose time is from another time zone, the weekdays are the days it shows on in your time zone, and the repeat is then in your time zone. One exception: in a repeat every second week or more, when a weekday that stays shows in another week than its own, the weekdays keep their names and that weekday shows a day off.

A repeat on a day of the month moves to the new day in the same way. One on the 31st, moved to the last day of a shorter month, stays on the 31st.

The repeat starts again on the new day. The dates you missed before it disappear from the calendar and no longer count toward an end after a number of times. The days you completed keep the day and time they had, but you can no longer reopen them. An end date that leaves no date for the repeat is removed.

If you change only the time, the series stays where it is. The new time applies from the current date on, and an end after a number of times still counts the dates before it. For a repeat that counts from completion, a new time restarts the series on the current date.

A new time for a repeat from another time zone puts the repeat in your time zone, so it shows at that time on every later date. One exception: when the date is on another day there than in your time zone, such as Monday 23:00 in New York that shows on Tuesday in Berlin, the repeat keeps its zone while the new time is still on that day there. Otherwise it starts again on the day you see, as described above. When that day has the number of an earlier date in the repeat's own time zone, the change cannot go to every later date, and the question says why, for example "In Berlin time this is on Oct 6, which is already completed or skipped." **Only this date** still works.

### What is not possible

You cannot clear the date of a repeating task, or move it to a day you already completed or skipped. A repeat that has ended, after **Stop repeating** or at its end, cannot get a new date. Reopen the task first.

## Review and reopen past dates

Each date you complete adds a row to the **Completed** group of the task's views. Click the row to open the details on that day. You can also right-click it and choose **Open details** or **Reopen**. Skipped dates are not listed. See [Review what you finished](views.md#review-what-you-finished).

**Reopen** makes the date due again. If completing that date had ended the series, the series opens again.

- If today's date is still open, it comes first. The task shows the reopened date once today is done.
- If you reopen several dates, the newest comes first.
- A reopened date you leave open is missed again when the next date arrives, unless you had already completed or skipped that one.
- You cannot reopen a date before the series' start, or one the repeat no longer falls on after you changed it.
- In a repeat that counts from completion, reopening a day before the latest one only removes it from the history.

## In lists and the calendar

A repeating task sits in your lists by its current date. **Today** lists it while that date is today or earlier, **Upcoming** lists it once, and the [matrix](matrix.md) uses the same date.

The [calendar](calendar.md) shows its dates like this:

- Completed dates are struck through.
- Missed dates are faded, with a red edge.
- Coming dates are faded.
- A day you moved has an arrow in place of the repeat icon.
- A day with a note has a page icon after the title.
- A day that only shows because it has a note is an outline without color.

## Duplicate or delete a repeating task

**Duplicate** makes a copy without history. The copy starts on the current date if that is not past, or else on the next date from today.

It keeps the end, unless the end would come before the copy's first date: then the copy never ends. A copy of a yearly repeat on Feb 29 repeats on Feb 28, so in leap years it is one day before the original.

**Delete** moves the task and its history to the Trash. Deleting it permanently from the Trash removes both, and this cannot be undone. The [CSV export](export.md) lists every completed or skipped date.
