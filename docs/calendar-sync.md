# Calendar sync

Calendar sync puts your scheduled tasks in a calendar, so you also see them on your phone and in other calendar apps. When you move, rename or delete an event there, the task follows.

It is in beta and runs on computers only. It works with iCloud, Nextcloud and other calendar services that support CalDAV. Google Calendar is not supported.

Sync stays off until you connect a calendar. See [Connections and privacy](#connections-and-privacy) for what is sent.

## What syncs

A task gets an event when it has a scheduled date and does not repeat. Logwell keeps these events in a calendar of its own, named **Logwell**. You can [connect more than one calendar](#connect-more-than-one-calendar).

| Part of the task | In the calendar | Can you change it there? |
| --- | --- | --- |
| Title | The title of the event | Yes, the task is renamed |
| Scheduled date and time | When the event is | Yes, the task moves |
| Duration | How long a timed event is. Without a duration it is 30 minutes | Yes, the task's duration changes |
| Completed | A ✓ before the title | No, complete and reopen tasks in Logwell |
| Deadline | A line in the description, such as "Deadline: 5 March" | No |

Lists, sections, tags, priority, **Urgent**, **Important** and linked notes stay in Logwell.

- A task without a scheduled date gets no event, also when it has a deadline.
- A repeating task gets no event.
- A subtask with a scheduled date gets an event of its own.
- A completed task keeps its event. A task that you completed before it was sent gets none.

A new event for a whole day shows you as free, and a timed one as busy. If you change that in your calendar, Logwell keeps your choice. It also keeps what you add to an event, such as a description, a place or an alert, but does not copy it to the task.

Logwell never changes or deletes an event that it did not make. An event that you add in your calendar does not become a task.

## Set up calendar sync

### Create an app password

An app password is a password for one app only, which you can take back at any time. Use one wherever your service offers it, not your account password. **Show me how**, under **Password** in Logwell's settings, shows the steps for iCloud and Nextcloud.

For iCloud, do not use your Apple account password:

1. Sign in at account.apple.com.
2. In **Sign-In and Security**, select **App-Specific Passwords**.
3. Select **Generate an app-specific password** and name it Logwell.
4. Copy the password that Apple shows.

Your Apple account needs two-factor authentication for this. When you change your Apple account password, you need a new app password.

For Nextcloud:

1. Sign in to your Nextcloud in the browser and open your personal settings.
2. Select **Security**.
3. At the end of the list of devices, create a new app password and name it Logwell.
4. Copy it at once. Nextcloud shows it only once.

For another server, create an app password for Logwell if your service offers them.

### Connect your calendar

Sync with one computer only. Connecting turns sync on for the computer you are on, and changes from your other devices reach the calendar through it. Two computers that sync can take each other's changes for yours and clear a scheduled date.

1. Open Settings, then Logwell, and find **Calendar sync (beta)**.
2. In **Service**, choose **iCloud**, **Nextcloud** or **Other (CalDAV)**.
3. For Nextcloud and other servers, enter the **Server address**. Copy it from your calendar service's settings.
4. Enter your **User name**. For iCloud, it is the email address of your Apple account.
5. Press the button next to **Password**, add a secret with a name such as `logwell-calendar`, and paste the app password as its value.
6. Choose **Connect…**.
7. Read the window **Connect to your calendar**, then choose **Connect and send**.

The window says how many tasks will be sent, and how many stay in Logwell because they have no scheduled date or they repeat. No calendar is made and no task is sent until you choose **Connect and send**.

Some servers do not let Logwell make a calendar. A window **Choose a calendar** then opens. Pick an empty calendar that you made for Logwell in your calendar app.

An orange triangle beside the password means that Obsidian found no password manager to encrypt it with. On Linux it needs KWallet or libsecret. Some desktops need Obsidian started with `--password-store=kwallet6` or `--password-store=gnome-libsecret`.

### The first sync

Before the first sync, Logwell takes a backup, listed as **Before first sync** under **Backups** on the Data page. Then it sends your open tasks that have a scheduled date and do not repeat.

The settings show **Sending your tasks** with the number sent, and you can keep working. A notice such as "iCloud calendar: 12 tasks sent." tells you when it is done.

To pause it, choose **Stop**. Nothing syncs until you choose **Continue**, which sends the rest. Nothing is sent twice.

### Connect more than one calendar

You can sync with several calendars, for example one in iCloud and one on a Nextcloud server. Choose **Add calendar…** in the settings, then connect it as you did the first one.

Every connected calendar gets all your scheduled tasks. When you change an event in one of them, the task follows, and then the other calendars.

If you change the same thing in two calendars, such as the time of one event, the one synced first counts. A notice tells you, as when you [change a task on both sides](#change-a-task-on-both-sides).

- Each calendar has its own switch, status and **Disconnect…**.
- The command **Sync with the calendar now** syncs every one that is on.
- A calendar app that shows two of these calendars shows each task twice.

### Sync from another computer

1. On the old computer, turn off **Sync with the calendar on this device** for each calendar.
2. Wait until your database and Logwell's settings have reached the new computer.
3. On the new computer, turn on **Sync with the calendar on this device** for each calendar.
4. If the settings say that no password is chosen on this device, choose **Change password…**.

If the new computer still shows the fields to connect, Logwell's settings have not reached it. Connecting there makes a second calendar.

## When it syncs

Logwell syncs on its own while Obsidian is open on the computer:

- When Obsidian opens.
- A few seconds after you edit a task that has a scheduled date, or had one.
- Every 5 minutes, to pick up changes made in the calendar. **Check the calendars every** sets this, from 5 to 60 minutes.

To sync at once, choose **Sync now** in the settings, or run the command **Sync with the calendar now**.

## Change an event in your calendar

Changes you make in the calendar arrive at the next sync, and a notice tells you about them:

- Move an event, and the task gets the new scheduled date and time.
- Make it longer or shorter, and the task gets that duration.
- Rename it, and the task gets the new title.
- Delete it, and the task's scheduled date is cleared. The task itself stays.

The notice has **Undo**, and Ctrl+Z (Cmd+Z on Mac) works too. Undo puts the task back, and the next sync changes the event to match.

Some changes work differently:

- If you changed the task's scheduled date in Logwell since the last sync, a deleted event is put back and the date stays.
- A completed task keeps its date when you delete its event. It gets a new event if you reopen it.
- For an open task, an event marked as cancelled counts as deleted. Logwell then removes it, with any text you wrote in it.
- An event that you move to another calendar counts as deleted. The moved event stays in that calendar.
- If you stretch an event over several days, the task takes its start, and the event goes back to the length of the task.
- If you make an event repeat, Logwell leaves it and its task alone.

## Delete or unschedule a task

When Logwell deletes an event, whatever you added to it is deleted too, such as a description, a place or an alert. A notice tells you when text, a place or a link was deleted.

Logwell deletes a task's event when you do one of these in Logwell:

- Move the task to the Trash.
- Clear its scheduled date.
- Make it repeat.

An open task gets a new event when you restore it from the Trash, or bring its date back with **Undo**.

## Change a task on both sides

If you change different things on each side, such as the title in one and the time in the other, both changes apply. If you change the same thing on both sides, Logwell keeps its value and writes it to the calendar.

A notice shows both values and offers **Use the calendar's**. It closes after a few seconds, and Logwell keeps no copy of the calendar's value. When more than three tasks are affected at once, one notice gives their number and has no button.

## When many events are gone at once

Many missing events can mean a mistake or a problem on the server. Logwell then asks you before it changes those tasks. This happens when 5 or more events are gone at once. It also happens when all of them are gone and there are at least 2.

Events of completed tasks are not counted. Other tasks keep syncing.

Choose **Review…** on the notice or in the settings. The window names some of the tasks and offers:

- **Clear their scheduled dates** clears the dates, with **Undo**. The tasks stay in Logwell.
- **Put the events back** makes the events again from your tasks, without anything you had added to them.
- **Decide later** changes nothing. Closing the window does the same.

## Restore a backup

After you restore a backup, your restored tasks win. The next sync changes the events to match them, so changes made in the calendar since that backup are overwritten. The same happens when you import with **Replace all** or choose **Keep mine**.

- Logwell does not clear a scheduled date on its own after a restore. It puts a missing event back, or asks you when many are missing.
- You may see notices that tasks changed in both places.
- An event can stay in the calendar without a task, for example for a task that you added after the backup. Delete it in your calendar app.

If you put an older database file back yourself, with Git or your sync tool's version history, Logwell does not see a restore. Your tasks can then take what the calendar says, with **Undo** on the notice.

## Disconnect a calendar

Choose **Disconnect…** next to the calendar in the settings. Syncing with it stops. Your tasks stay as they are, and the calendar and its events stay on the server. Other calendars stay connected.

When you connect again, Logwell makes a new calendar and sends your open scheduled tasks to it. Delete the old calendar in your calendar app, or you see those tasks twice. If your server makes you choose a calendar, you can choose the old one, and Logwell finds its events again.

## Connections and privacy

- **When:** While you connect, when Obsidian opens, a few seconds after you edit a task with a scheduled date, at the interval you set, and when you choose **Sync now**. A device with the switch off does not sync.
- **To where:** The server of each connected calendar: `caldav.icloud.com` for iCloud, or the address you enter. When the server sends Logwell on to another address, Logwell goes there too, with your password.
- **Over what:** HTTPS. An `http://` address works only for this computer or your home network, and Logwell asks first. Your password and tasks are then sent without encryption.
- **What is sent:** Your user name and password with each request. For tasks that sync: the title, the ✓, the scheduled date or time with its time zone, the duration, the deadline, free or busy, an id for the task and the time of sending.
- **What is not sent:** Lists, sections, tags, priority, **Urgent**, **Important**, linked notes, habits, focus records and tasks that never had an event.
- **What is read:** Which events are in the Logwell calendar, and the content of your tasks' events. When your server does not let Logwell make a calendar, also the names of your calendars.
- **What is kept:** Your database remembers which event belongs to which task, and what that event last said about the task. Logwell's settings keep the server and calendar addresses, the calendar's name, your user name and the name of the secret.
- **Your password:** Obsidian keeps it in its secret storage. It is never in your database, a backup, an export or a notice.
- **How to stop:** Turn off **Sync with the calendar on this device**, or choose **Disconnect…**. You can also delete the secret in Obsidian and the app password at your service.

## Fix a problem

Nothing retries in a loop. The next try is your next edit or the next check of the calendar.

### When you connect

| Notice | What to do |
| --- | --- |
| "No calendar service was found at this address…" | Copy the address from your calendar service's settings. |
| "This address cannot be used…" | Use an address that starts with `https://`. |
| "The server refused the user name or password…" | Check both. iCloud needs an app password. |
| "The secret you chose is empty…" | Choose the secret that holds your password. |
| "The server could not be reached…" | Check the address and your connection. |
| "The server asks to wait…" or "The server has a problem…" | Try again later. |
| "The server refused access to your calendars." or "The server refused to make the calendar." | Check that your account may use and make calendars. |
| "This calendar is already connected." | Connect a different calendar. |
| "Logwell cannot make a calendar on this server and found none that it can use…" | Make an empty calendar in your calendar app, then connect again. |

### While it syncs

A notice names the calendar it is about, such as "iCloud calendar" or "Nextcloud calendar". For another server it says "CalDAV calendar". The table leaves the name out.

| Notice | What to do |
| --- | --- |
| "… calendar: no password is chosen on this device." | Choose **Open settings**, then **Change password…**. |
| "… calendar: the server refused the user name or password." | Create a new app password if the old one no longer works. Then choose **Change password…** in the settings. |
| "… calendar: the server could not be reached." | Check your connection. Your changes are kept. |
| "… calendar: the server asks to wait." or "… calendar: the server has a problem." | Wait. Your changes are kept. |
| "… calendar: the server refused access to the calendar." | Check on the server that your account may still change the calendar. |
| "… calendar: the server gave an answer that Logwell cannot use." | Wait. If it keeps coming back, [report it](troubleshooting.md#report-a-bug). |
| "… calendar: the "Logwell" calendar no longer exists on the server." | Your tasks and dates are unchanged. In the settings, choose **Create it again…** to make a new calendar and send your tasks. |
| "… calendar: the database cannot be written now." or "… calendar: the database could not be saved." | See [Troubleshooting](troubleshooting.md). |
| "Calendar sync stopped: the calendar is no longer connected…" | It was disconnected or replaced on another device. Look in the settings first, and connect only if it is not there. |
| "The event of "…" in the … calendar repeats, so Logwell leaves it alone." | Remove the repeat in your calendar app. |
| "The event of "…" in the … calendar cannot be read, so Logwell leaves it alone." | Delete the event in your calendar app. If the task's scheduled date is cleared, choose **Undo** to get it back with a new event. |
| "The event of "…" in the … calendar could not be synced…" | Logwell tries again at every sync. If it keeps coming back, [report it](troubleshooting.md#report-a-bug). |

See also [Settings and commands](settings-and-commands.md#calendar-sync-beta) for every setting.
