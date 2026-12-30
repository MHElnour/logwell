# Quick Add

Quick Add turns one line of text into a task. You type the title and its details together in one line, and Logwell picks out the date, list, tags, priority, duration, note and repeat while you type.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/quick-add-dark.png">
  <img src="images/quick-add-light.png" alt="The Quick add task window with the text Call the vet tomorrow 4pm @Home #calls !1 and chips for the date, list, tag and priority">
</picture>

## Open Quick Add

You can type a new task in two places, and both read your text the same way.

**The add bar** sits at the top of a list view. Press Enter to add the task, and the bar is ready for the next one. The view fills in the obvious part for you:

- In Today, the task gets today's date.
- In a list, it goes into that list.
- In a tag view, it gets that tag.

**The Quick add task window** opens with the command **Quick add task** or the plus button in the list header. Enter adds the task and closes the window. If **Keep quick add open after saving** is on, the window stays open.

If you keep typing while a task is still being saved, that text stays in the field for the next task, and the window stays open with it.

The **Add subtask** bar in the details pane reads text in the same way. See [Tasks](tasks.md#add-subtasks).

## See what Quick Add found

Quick Add shows you what it understood before you save. Each word it recognizes is highlighted, shown as a chip under the input and taken out of the title. `Pay rent friday @Home #errands !1` becomes the title "Pay rent" with a date, a list, a tag and a priority.

- To keep a chip's words in the title as plain text, press × on the chip.
- When you type the same kind of value twice, the later one wins, and the earlier chip says "Replaced by a later value".
- Times are the exception. The first time wins, and a later one stays in the title, as in `Call at 4pm and at 5pm`.
- Vague words, such as "next month", "this evening", "in may" or "sun", show as a suggestion such as "Use as date?". It applies only when you click it or press Enter on it.

### Choose when there are two readings

Sometimes your words can mean two things, and the chip lets you pick.

- `at 5` asks for 05:00 or 17:00.
- `friday` typed on a Friday asks for Today or Next week.
- In a repeat, such as `every day at 7`, the task is not saved until you choose. Enter opens the choice, and choosing saves.

A weekday can also disagree with the day you give. For example, you type `Friday 15th` and the 15th is a Thursday. The chip says "The 15th is a Thursday" and asks for that day or the nearest Friday that is not already past. The task is not saved until you choose, unless a later date replaces it.

If you also typed a time such as `at 7`, each day comes at 07:00 or 19:00.

## Fix an unknown list or note

Logwell never creates a list from text, so an `@list` that does not exist stops the save. Press Enter and a picker opens with Inbox selected. Choose a list and the task is saved.

A `[[note]]` that matches several notes shows how many, and you can open the chip to choose one. If you save without a choice, the task has no note and the text stays in the title.

While you type `@`, `#` or `[[`, Quick Add suggests your lists, tags and notes. After `@Work/`, it suggests the sections of Work.

## Set values by hand

If you would rather pick than type, the add bar has two buttons for it.

**Date** opens a small window where you switch between **Date** and **Duration**:

- On **Date**, pick **Today**, **Tomorrow**, **Next week**, **Tonight** or a day in the month, and set **Time**, **Deadline** and **Repeat**.
- On **Duration**, pick 15m, 30m, 45m, 1h, 1h30 or 2h, or type the minutes.
- **Clear** removes the values, and **OK** closes the window.

**Priority, list, tags and note** opens the priority flags and the rows **List**, **Tags**, **Description note** and **Matrix quadrant**.

What you pick shows as a chip next to the recognized ones, with × to remove it. A value you set by hand wins over typed text, which then shows as a suggestion such as "Replace date?".

In the Quick add task window, **All fields** lists these:

- **Date**, with **Time** beside it. **Time** needs a date first.
- **Deadline**, **Repeat** and **Duration (min)**.
- **List**, **Matrix** (**Urgent** and **Important**) and **Tags**.
- **Note** (**Link existing note**).

A repeating task has no deadline. If you add both, the task is saved without the deadline, and a notice tells you.

## Use the keyboard

You can do all of this without the mouse.

- Enter adds the task.
- Tab moves from the input to **Date**, then the more button, then the chips.
- Left and Right move between chips.
- Enter opens or accepts a chip.
- Delete or Backspace keeps a chip's text in the title.
- Escape closes an open small window or chip picker first, then the Quick add task window.

## What you can type

Here is what you can type. You do not need to learn it all, because the chips show you what it found.

| You want | You type | Notes |
| --- | --- | --- |
| A date | `today`, `tomorrow`, `in 3 days`, `next week`, `this weekend`, `the day after tomorrow` | `next week` is seven days from today. |
| | `friday`, `next fri`, `this monday`, `on friday`, `scheduled for monday` | A weekday means its next date. `next` before it means that day in next week, which runs Monday to Sunday. So do `friday next week` and `next week friday`. `next weekday` is the next Monday to Friday. |
| | `Friday 16th`, `Friday the 16th`, `Fri 16`, `on Fri 16` | The weekday and the day together: the next 16th. |
| | `on the 20th` | The next 20th, this month or next. |
| | `this morning`, `this afternoon` | Today, with no time unless you type one: `this morning at 9` is today at 09:00. |
| | `Oct 5`, `5 Oct 2026`, `2026-10-05`, `10/5` | Without a year, the next such date. |
| | `last day of March`, `last day of next month`, `on the last day of the week` | The last day of that week, month or year. After `by` it is a deadline. `last day of the month` is a [monthly repeat](repeating-tasks.md). |
| A date and time | `at 7pm`, `19:00`, `at noon`, `at 0900`, `tomorrow at 7pm`, `in 2 hours` | A time without a date means the next such time. |
| | `tonight`, `tonight at 9` | Today at the **Evening time** setting (20:00 unless you change it), or at the time you type. |
| A deadline | `by friday`, `by Oct 9`, `by 5pm`, `until tomorrow` | `by` right before a date makes it a deadline. So does `until` when the task does not repeat, as in `Wait until tomorrow`. |
| | `due friday`, `due by friday`, `due on friday`, `deadline friday`, `deadline: friday`, `before friday` | These work exactly like `by`. |
| | `within 3 days`, `within a week`, `within 2 weeks` | A deadline that many days or weeks from today. |
| | `EOD`, `at EOD`, `end of day`, `end of tomorrow`, `end of Friday`, `end of this Friday`, `Friday EOD`, `tomorrow end of day` | That day. |
| | `end of week`, `end of next month`, `end of the year`, `end of March`, `at the end of the month`, `by the end of this week` | The last day of that week, month or year. A week ends on the day before the one set in **Week starts on** in [settings](settings-and-commands.md). A month by its name is the next time that month ends. `end of March 2027` and `end of March, 2027` name the year. |
| A date and a deadline | `Report Monday due Friday`, `Tax form, deadline Friday 16th, scheduled for Monday 12th` | Each date goes to its own field. |
| A planned duration | `for 45m`, `for 1h30m`, `for 90 min`, `for 1.5 hours`, `for half an hour` | From 1 minute to 24 hours. |
| A list | `@Home`, `@Work` | See [Names of lists and tags](#names-of-lists-and-tags). |
| A list and section | `@Work/Admin` | The Admin section of Work. |
| A tag | `#errands`, `#home/garden` | A new tag is created when you add the task. |
| A linked note | `[[Budget]]`, `[[Home/Budget]]`, `[[Budget\|alias]]` | Matches the note by path, then by name. |
| A priority | `!1` or `!high`, `!2` or `!medium`, `!3` or `!low` | It must be a separate word. |

### Dates and times

- A date before today is not set. The words stay in the title, and Quick Add offers the date with "Use as date?", as in `Report yesterday` and `Report Oct 5 2025`. An earlier time today still counts. In a repeat the start may be before today: `every day starting Oct 5 2025`. The date field of a task takes any date you type.
- A day with `'s`, as in `Send Friday's report`, stays in the title, and Quick Add offers the date.
- A number of four digits next to a date is its year only from 2000 to 2099. `Pay rent Oct 31 1200` is on October 31, with the title "Pay rent 1200". A number with a currency sign, as in `2027€`, is an amount.
- A number with no `th` counts as the day only at the end, before punctuation, before a time or before `EOD` or `end of day`. `Read Friday 2 chapters` keeps "2 chapters" in the title.
- A day alone needs `on`. `the 20th` stays in the title.
- If you type today's date without a year, it means today. `Feb 29` without a year is the next leap day.
- A two-digit number after a comma is not a year. `Party May 5, 20 guests` is May 5, with "20 guests" in the title.
- The **Date order** setting decides what `10/5` means. With Day/month order, `from 12 Oct` sets the date, but "from" stays in the title. `Oct 15` is 15 October, as in Month/day order.
- In `Pills 3 times a day`, "a day" sets nothing by itself. Quick Add only offers it with "Use as date?", and the same goes for "a week" in `twice a week`.
- Four digits after `at` are a 24-hour time, also in a repeat: `every day at 0900`.

### Deadlines and durations

- The words for a deadline leave the title, so `Report due friday` is "Report". Away from a date they stay text, as in `Due diligence tomorrow`.
- A day next to `EOD` or `end of day` is the deadline on that day, before or after it and with or without a comma. `Friday EOD`, `by Friday, end of day` and `EOD, Friday` are due Friday, and nothing is scheduled. `on Oct 20 EOD` is due on October 20. A time next to `EOD` goes with the day: `Friday EOD 5pm` and `5pm EOD Friday` are due Friday at 17:00. A date with its own time, a range and `next week` stay dates of their own, as in `Friday 5pm EOD`.
- A repeating task has no deadline, so in a repeat that day is the first date: `Report every day Oct 12 EOD` starts on October 12.
- A date right after any other "end of ..." is the deadline instead: `end of month Oct 20` is due on October 20. A weekday next to `end of week` is the deadline too, before or after it: `Friday end of week`, `end of week Friday` and `end of week, Friday` are due Friday. When that weekday is no longer in this week, as in `Tuesday end of week` on a Wednesday, Quick Add asks which of the two days is the deadline.
- "end of ..." and "last day of ..." count at the end of what you type, or right before a time, a list, a tag, a priority, a duration or punctuation. `Report end of March 5pm` is due on March 31 at 17:00, and `Finish report end of month - call Anna` is due on the month's last day.
- After `by` or another word for a deadline they count anywhere. `Send it by end of month to Anna` is due on the month's last day, and the title is "Send it to Anna".
- Anywhere else the words stay in the title, as in `End of month report`, and Quick Add offers them with "Use as date?". Without a word for a deadline, only `EOD` and `end of day` count anywhere.
- A word joined on with a dash or an apostrophe is part of the title: `end of month-end report` and `EOD's report` stay whole, and the date is only offered.
- A period that is over sets nothing, as in `end of last month`. When a number after the words may be the day or the year you mean, the words stay in the title and are offered: `end of March 5`, `end of March, 5`, `end of month 2027`. The same goes for two periods in one, as in `end of March/April`.
- Any other number after the words is title text, and the words count. `Pay rent end of month 1200` is due on the month's last day, with the title "Pay rent 1200", and `Report end of month - 3 pages` keeps "Report - 3 pages".
- A number alone next to the words is title text, never the hour: `Pay invoice 23 end of March` and `Pay invoice 23 Friday EOD` keep "Pay invoice 23", and `Read EOD 20 pages` keeps "Read 20 pages". A time needs `at`, a colon or am or pm: `Call 5pm end of month` is due on the month's last day at 17:00.
- A weekday right before the end of next week, a month or a year is one date with it. When that last day is another weekday, as in `Friday end of month`, Quick Add asks which of the two days is the deadline, and the task is not saved until you choose. `Saturday end of month` is due on the month's last day when that is a Saturday.
- On a task that does not repeat, "end of ..." after `to`, `till`, `through`, `from` or `starting` stays in the title with that word, as in `Budget to end of month`, and Quick Add offers the deadline. After a date it is the deadline: `Trip from Oct 20 to the end of the month`.
- When you type two deadlines, the one you type last wins.
- A duration longer than 24 hours shows an error chip. Without `for`, as in `Gym 2h`, the duration stays in the title.

### Date ranges

A range of two dates sets both dates of the task: the first is its date and the second its deadline.

- `Trip Oct 20 to Oct 25`, `Oct 20-25`, `from Oct 20 until Oct 25` and `Monday until Friday` all work.
- A time after the range belongs to the start. `Trip Oct 20 to Oct 25 at 9am` starts at 09:00.
- When the start has two readings, as in `Trip Oct 20 to Oct 25 at 5`, the task is not saved until you choose.
- In a repeat, the range is the repeat's first and last date instead.

Some ranges are only a suggestion:

- A range that ends in a time, such as `Friday until midnight`.
- A range whose end comes before its start, such as `Oct 25 to Oct 20` or `Oct 30 to Oct 2`.
- A time range, such as `3-4pm`.

For the first two, the suggested date is the start as you would get it typed alone. `Friday until midnight`, typed on a Wednesday, suggests the coming Friday.

### Names of lists and tags

- For a list, the exact name wins. Otherwise capitals, spaces, `-` and `_` do not matter. If that finds several lists, the name counts as unknown.
- A section after `/` is matched like a list name. It wins over the section of the view you add from. A section the list does not have stops the save.
- Type a tag by its own name, like `#garden` for `home/garden`, or by its full path.
- A path whose name another tag already uses, like `#work/garden`, stays in the title.
- Text like `#42` or `@5` stays in the title unless a tag or list with that name exists.

### Priority

`Wow!` and `!4` stay text. Punctuation around a priority is fine, as in `!1.` or `(!2)`.

### Repeats

You can also type a repeat, its time, its first date and its end, such as `Pay rent every month on the 1st`, `Stretch daily at 7am` or `Pills every day until Dec 1`. See [Repeating tasks](repeating-tasks.md#type-a-repeat) for every phrase you can type.

- A repeat Quick Add cannot make yet, such as `every 3 hours`, stays in the title, marked "Recurrence not supported yet". It is never read as a date.
- A time typed right before a repeat is its time, just like one typed after it. `Wake at 6am every day` repeats at 06:00.
- After a repeat's time, a time range uses only its start. `Gym every monday at 6pm to 7pm` repeats at 18:00 and keeps "to 7pm" in the title.

## Keep words as plain text

Sometimes a word that looks like a date is just part of your title.

- Put the words in double quotes. `Read "Friday night lights"` reads no date and keeps the quotes in the title.
- Put a backslash before a word or token. It is kept as text, with any phrase that word starts, and the backslash is removed.
  - `Buy \today paper` becomes "Buy today paper".
  - `Pay \by friday` stays "Pay by friday", with no deadline.
  - `\@Work` stays "@Work".

## Daylight saving

Your clock changes twice a year in some places, and Logwell handles both days.

- A time that does not exist on a spring-forward day moves to the next valid time. Its chip says "Adjusted for daylight saving".
- A time that happens twice on a fall-back day uses the first one. Its chip says "Ambiguous time; using first occurrence".

## Good to know

- If nothing is left of the title, Logwell keeps the full text as the title.
- A comma or semicolon next to a recognized word is removed with it.
- Another mark, such as `-`, `.` or `!`, is removed when it is left at the start or end of the title with no word attached to it. So are empty parentheses. `Pay rent - tomorrow`, `Pay rent tomorrow.` and `Pay rent (@Work).` all become "Pay rent".
- A mark attached to a word of the title stays, as in `Wow! tomorrow` or `Pay rent: tomorrow`.
