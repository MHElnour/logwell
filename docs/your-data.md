# Your data

Your tasks stay with you, in one database file in your own vault. This page shows where your data lives, how it is saved and backed up, and how to get it back, sync it, export it and import it.

## Where your data lives

### The database file

It is one file with the extension `.cpbase`, in the folder you chose when you created it. It holds:

- Your lists, sections, tags and tasks, with their repeats.
- Habits and check-ins, focus records and the Trash.

It is plain JSON text with one line for each record, so a change to one task changes one line.

### Your notes

A task's description note is stored as a path only. Logwell never copies a note's text into the database and never deletes your notes. It edits only the description notes that TickTick sync created. See [Description notes](ticktick-sync.md#description-notes).

### Settings and backups

Settings are in `.obsidian/plugins/logwell/data.json`.

Backups are in `.obsidian/plugins/logwell/backups/`, with one folder for each database. If your sync tool also syncs the `.obsidian` folder, your devices share this folder. Otherwise it stays on this device. See [Backups on several devices](#backups-on-several-devices).

### This device

Obsidian's local storage holds what belongs to one device. It does not sync. It holds things such as:

- A running focus timer.
- The habit reminders already shown.
- The new tasks TickTick sync sent but has not linked yet.
- Whether calendar sync is on, and the tasks that wait for your choice about their events.
- The AI apps switch and port, for this vault.
- For each database, every AI access key's name, app, access, lists and fingerprint.
- For each database, the last 200 calls from AI apps: time, key, tool, result, and the task's ID when there is one.

## How Logwell saves

Logwell saves a moment after you stop editing, and at the latest a couple of seconds later. It also saves when the window loses focus or is hidden, and when Obsidian quits. To take back a change, see [Undo](tasks.md#undo).

### When the last save fails

If the last save before Obsidian quits or a database closes fails, your changes are kept as a conflict copy. If that copy cannot be written either, a notice says that the changes are lost.

For a save that fails while you work, see [Troubleshooting](troubleshooting.md#a-notice-says-the-database-could-not-be-saved).

## Back up and restore

If something goes wrong, you can go back to an earlier state. Logwell keeps snapshots of each database in its backup folder. The Data page, opened with **Data** at the bottom of the sidebar, lists them under **Backups**, newest first.

Each one has a label that says why it was taken. Logwell keeps a fixed number in each group and removes the oldest ones:

| Group | Labels and when they are taken | Kept |
| --- | --- | --- |
| Snapshots | **Snapshot**: when the database opens, then about every hour while you make changes<br>**After reload**: the first save after the file changed outside Obsidian<br>**Before upgrade**, **Before repair**, **Before import**, **Before restore**, **Before first sync**: before that action | The newest 10 of all these together |
| Daily snapshots | **Daily snapshot**: once a day, on days you use the database | The newest 7 |
| Handled conflict copies | Not in this list. See [Sync](#sync) | The 10 you handled last |

Logwell also logs each saved change, so a damaged file can be recovered up to the last one.

### Restore a snapshot

A restore replaces every record in the database with the snapshot's: tasks, lists, habits, focus records, the Trash and the rest. Your notes and settings stay as they are. With [calendar sync](calendar-sync.md#restore-a-backup) on, the next sync changes the calendar's events to match the restored tasks.

Logwell takes a **Before restore** backup first. **Undo** cannot take a restore back, and the restore clears the Undo history. To go back, restore the **Before restore** backup.

1. Open the Data page and find the snapshot under **Backups**.
2. Choose **Restore**, then **Restore** again to confirm.

Each restore adds two snapshots, so trying several old ones in a row pushes out the oldest. **Restore** is unavailable while the database is read-only. See [Troubleshooting](troubleshooting.md#the-database-opened-read-only).

Snapshots sit next to the plugin, in your vault's `.obsidian` folder. Use **Export backup** for a file you can keep anywhere.

### A damaged or read-only database

When Logwell cannot read the file, or a newer version of Logwell saved it, the database opens read-only. You can look at everything, and nothing is written to the file.

For a damaged file, **Restore backup** in the banner writes the backup that is shown into the database file. It replaces the damaged text without asking again. Logwell keeps a copy of that text under **Conflicts**, when it can tell which database the file is. See [The database opened read-only](troubleshooting.md#the-database-opened-read-only) for each cause and what to do.

### Backups on several devices

If your devices share the backup folder, they share one list of snapshots. The limits above count for all of them together, so a snapshot from one device can push out an older one from another.

#### The files of each device

Each device also keeps its own files, so that its changes do not depend on the shared list. They are in the `devices` folder inside the database's backup folder:

- Its latest 2 full copies.
- A log of the changes saved after them.

No other device changes or removes them. They are not listed on the Data page.

#### When Logwell uses them

If another version of the database replaces changes you saved on this device, Logwell uses these files to restore them as a conflict copy.

#### A device with version 0.6.0 or older

Update Logwell on all devices. After such a device saved the database many times, Logwell cannot always tell whether something is missing. It then keeps a conflict copy although nothing may be missing.

#### Space

The backups of a database take up to 17 snapshots, up to 10 handled conflict copies, and 2 copies for each device. Each is about the size of the database file. Conflict copies that wait for your choice come on top.

#### A device you no longer use

Logwell never deletes another device's files. You can delete them yourself to free the space. Logwell cannot bring them back.

1. Make sure that all changes from the old device have reached your database.
2. In the `devices` folder, delete the files that have not changed for a long time.

The start of each file name is the device's id. The files of a device you still use have recent dates.

## Sync

The database is one file, so any tool that syncs your vault syncs it. Use one device at a time, and let the sync finish before you switch devices.

Devices that share one database should have the same **Time zone** setting. Then every task is on the same day on all of them. See [Settings and commands](settings-and-commands.md#time).

- **Obsidian Sync.** `.cpbase` is not one of the file types it syncs by default. Turn on "Sync all other types". Logwell reminds you once, when you create your first database.
- **Other file-sync tools.** No change is needed.
- **Git.** See [Git](#git) below: one line in `.gitattributes` is needed.

### When the file changes outside Logwell

When the file changes from outside, Logwell loads the new version, even if the change arrives while the database is still opening.

It keeps your version as a conflict copy when:

- This device has unsaved changes at that moment.
- The new version leaves out changes that were already saved. This includes a file that was put back to an older version, for example by a sync tool.

### Do not edit the file by hand

Edit tasks in Logwell, not in the file. Logwell tells versions apart by the revision on the file's first line, which every save writes anew. An edit that leaves the first line as it is, such as changing a task's line, is not seen as a change. The next save overwrites it.

### Choose Keep mine or Keep theirs

A notice tells you about a conflict copy. You choose between **Keep mine** and **Keep theirs**. There is no merge: you keep one version. Neither button asks again, so read this first.

- **Keep mine** replaces every record with those in your copy. What only the current version had leaves the database, but it is in the **Before restore** backup taken first. **Undo** cannot take this back, and it clears the Undo history.
- **Keep theirs** keeps the current version and moves your copy to a "resolved" folder. The app does not list that folder, so you cannot choose that copy again from Logwell.

The same buttons are on the Data page under **Conflicts**. A version-control merge copy, or a copy whose header cannot be read, shows only **Dismiss**.

A copy that waits for your choice is never deleted. Of the copies you handled, Logwell keeps the last 10.

If you rename or move the active database file inside Obsidian, Logwell follows it. For other notices, such as a damaged file or a copy made by a sync tool, see [Troubleshooting](troubleshooting.md#a-conflict-copy-appeared-after-sync).

### Git

Git merges text files line by line, and the database keeps one record per line. When two computers both saved a change, Git can merge the file and leave merge markers in it, so Logwell cannot read it.

One line in the `.gitattributes` file at the top of your vault stops that: Git then keeps one whole file and never merges the database.

```
*.cpbase merge=binary -text
```

#### Add the line

Add it once, on one computer:

1. Open **Settings > Logwell > Database** and choose **Add to .gitattributes** on the **Git sync** row. You can also add the line yourself.
2. Commit the change. Git carries the line to your other computers with their next pull.

The row shows only in a vault that has a `.git` folder and no such line yet. The button adds this one line, creates the file if it is missing and changes no other line.

If your vault is inside a larger repository, the vault has no `.git` folder and the row is not there. Add the line to the `.gitattributes` file at the repository root instead, then commit it.

#### What to expect

The line applies to merges made after it reached a computer. Say the other computer had saved changes to the database before it pulled the line. That one pull can still leave merge markers in the file, and Logwell there shows a version-control merge copy once. The next pull does not.

With the line in place:

- Pull before you edit on the other computer, and let the pull finish, so each computer starts from the latest database. This also brings the line to a computer that did not have it yet.
- If both computers saved since their last pull, Git keeps the whole database of the computer that pulls and may list the file as conflicted. Your Git plugin may show it that way: commit as usual.
- The other computer then receives that whole file. Logwell there sees that its own changes are missing and offers [Keep mine and Keep theirs](#choose-keep-mine-or-keep-theirs).

A database that Git already merged with markers opens read-only. See [Troubleshooting](troubleshooting.md#version-control-merge-copy).

## Upgrade the database

You do not have to do anything to upgrade. A database written by an older version of Logwell is upgraded once when you open it. A **Before upgrade** snapshot is taken first, and a notice says "The database was upgraded from schema X to Y. A backup was taken first."

If the new version cannot hold something, the notice goes on with "Only the backup still has:" and names it.

An older version of Logwell cannot write a newer database: it opens it read-only. Update Logwell on every device that uses the database. See [Troubleshooting](troubleshooting.md#the-database-is-newer-than-this-plugin).

## Export a backup

**Export backup**, on the Data page under **Backup and export**, saves the whole database as one JSON file:

1. Choose **Export backup**.
2. Pick a folder in your vault.

The file is named `logwell-backup-YYYY-MM-DD.json`, with " (2)" and so on if that name exists. It holds every record, but not your notes, only the links to them. It is the only export that Logwell can import again.

## Import a backup

An import changes the database, so Logwell shows you a preview first. Either import takes a **Before import** backup. **Undo** cannot take an import back, and it clears the Undo history. To go back, restore that backup.

1. Choose **Import backup** and pick a Logwell backup file from your vault.
2. Read the preview. It shows the file's schema version, how many records of each kind it holds, and how many records a merge would add, overwrite and remove. Open **Records a merge would change** to see them.
3. Choose **Merge by ID**, **Replace all** or **Cancel**. **Cancel** changes nothing.

If Logwell had to repair something in the backup, such as a repeat that cannot be read, the preview lists it. The preview also lists what an older backup holds that this version cannot. The backup file itself is not changed.

A backup from a newer version is refused until you update Logwell. If the database changes while the preview is open, nothing is imported and the preview opens again. Export and import are unavailable while the database is read-only.

### Merge by ID

**Merge by ID** adds records you do not have. It follows these rules:

- When a record exists on both sides, the newer one wins.
- When a task is in the Trash on one side and not on the other, the later action wins. The preview lists it.
- A task you purged from the Trash can come back from an older backup.
- A section from the backup is not added when the same list here already has a section of that name, for example one you deleted and created again. Its tasks go to the section here.

### Replace all

**Replace all** replaces every record with the file's. Records that only your database has are gone from it. They stay in the **Before import** backup.

## Export to a spreadsheet

**Export CSV** writes one spreadsheet file for each kind of record into a folder of its own in your vault. It does not change your data and cannot be imported. See [CSV export](export.md).
