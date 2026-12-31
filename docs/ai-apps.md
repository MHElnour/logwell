# Connect AI apps

You can ask an AI app on your computer about your tasks, for example what is due this week. With your permission it can also change them, for example add a task or move tasks to another list. It can reach them only while Obsidian is open.

The connection stays off until you turn it on and make an access key. An access key is a long secret text, like a password, that you give to the app.

This works on desktop computers only. The web and phone versions of AI apps cannot connect, because Logwell only listens on this computer.

## What an app can do

Each key is **Read only** or **Read and write**, and you choose which when you make it.

With either key, an app can:

- Read your lists, sections, tags and task counts.
- Search your tasks.
- Open one task with its details, subtasks and repeat.

With a **Read and write** key, it can also:

- Add tasks and subtasks.
- Change a task's title, list, section, tags, dates, duration, priority, **Urgent**, **Important** and repeat, or make it a subtask.
- Complete, skip and reopen tasks.
- Create and rename lists, sections and tags, and move a tag under another tag.
- Delete tasks, sections, lists and tags.
- Undo its own last change.

A key for chosen lists works only in those lists. It can create, rename and delete their sections, but it cannot create, rename, move or delete lists and tags.

## Try asking

Ask in your own words, for example:

- "What is due this week in Home?"
- "Add a task to call the bank tomorrow at 15:00."
- "Move everything from Home to Work."
- "Complete the task Buy stamps."
- "Make a list called Garden with a section called Spring."

The first one works with any key. The others need **Read and write**, and the last one also needs a key for all lists.

## What it can never do

Some things stay closed to every key. No key can ever:

- Delete tasks permanently or empty the Trash.
- Read, create, change or delete your Markdown notes. It sees a linked note's file path and whether the note exists, never its text. An app that can open files on your computer, such as Claude Code, can still read your notes by itself.
- Export, import or restore backups.
- Use TickTick sync or see your TickTick token.
- Change Logwell settings or keys.

## Turn it on

Turning it on takes one switch.

1. Open Obsidian **Settings**, then **Logwell**, then **AI apps**.
2. Turn on **Allow AI apps on this computer**. It works at once. You do not restart anything.
3. Whenever you turn the switch on and the open database has no key yet, Logwell opens **New access key**.

Logwell listens on `127.0.0.1`, which is your own computer's private address. Other devices cannot reach it. After you restart Obsidian, it starts again by itself.

## Make an access key

Make one key for each AI app, so you can remove one without touching the others.

Anyone who has a key, and can run a program on this computer, can read what the key may see: the items under [What is sent](#connections-and-privacy). With **Read and write**, they can change it too.

So keep each key to yourself. To take a key back, choose **Revoke** on it, and it stops at once.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/new-access-key-dark.png">
  <img src="images/new-access-key-light.png" alt="The New access key window with Claude Code as the app, Read and write access, all lists, and two notes on what the app can change and what is sent to its provider">
</picture>

1. Choose **New access key**.
2. Choose the **App**.
3. Give the key a **Name**. Logwell fills in the app's name.
4. Choose **Access**: **Read only** or **Read and write**. It starts on **Read only**. With **Read and write**, a note says that the app can also add, change and delete what it sees.
5. Choose **Lists**: all lists, or only the ones you pick, for example Home. The app cannot see the other lists.
6. Read the note: a cloud AI app sends the tasks it reads to its provider. Logwell never sends note text to an AI app.
7. Choose **Create**.

Logwell then shows the setup steps for your app, with the key already filled in. **The key is shown only this once.** Logwell stores a one-way fingerprint of it and cannot show it again.

You cannot change a key's access later. If an app has a **Read only** key and you want it to change tasks, make a new key with **Read and write**. Then put it into your app with the steps for [changing a key](#see-the-steps-again-or-replace-a-key), and **Revoke** the old one.

## Set up your app

Now you give the key to the app, and each app has its own steps. Keep Obsidian open while you do this.

In the text below, `<your key>` stands for your key. On the setup screen it is already filled in.

If you changed the port in Logwell, use your number in place of `27125`.

The copy buttons on the setup screen appear only right after you create or replace a key.

### Claude Code

1. Open a terminal, paste this command and press Enter. (Choose **Copy command** on the setup screen.)

   ```bash
   claude mcp add --scope user --transport http logwell http://127.0.0.1:27125/mcp --header "Authorization: Bearer <your key>"
   ```

2. Type `claude mcp list` and press Enter. Logwell is listed as connected.
3. Start Claude Code and ask: "What is on my list today?"

The command makes Logwell available in every folder. It needs the `claude` terminal command, which the editor extension alone does not add.

Logwell copies the command and never runs it. This is on purpose, because running it would mean the plugin starting other programs.

### Claude Desktop

1. Download the Logwell extension. Claude Desktop needs this small add-on to reach Logwell on your computer. (Choose **Download extension** on the setup screen; the file is also on Logwell's GitHub releases page.)
2. Open Claude's Extensions page. Paste this address into your browser:

   ```text
   claude://claude.ai/settings/desktop/extensions
   ```

   Or in Claude Desktop: **Settings**, **Extensions**, **Advanced settings**, **Install Extension**.
3. Drag the downloaded file onto that page, then choose **Install**. Claude Desktop asks before it installs.
4. Paste your key into the **Access key** field. If you changed the port in Logwell, set **Port** to that number. (Choose **Copy key** on the setup screen.)
5. Start a new chat and ask: "What is on my list today?"

The extension marks the key as sensitive so Claude Desktop treats it as a secret. Claude Desktop may ask before it uses a Logwell tool, depending on your extension settings.

An installed extension does not update itself. When the release notes say the extension changed, update Logwell, choose **Download extension** again and install it the same way.

### VS Code

1. Open the file `~/.copilot/mcp-config.json`. Create it if it is not there. On Windows it is `%USERPROFILE%\.copilot\mcp-config.json`.
2. Paste this and save. If the file already lists servers, add only the `logwell` part. (Choose **Copy text** on the setup screen.)

   ```json
   {
     "mcpServers": {
       "logwell": {
         "type": "http",
         "url": "http://127.0.0.1:27125/mcp",
         "headers": {
           "Authorization": "Bearer <your key>"
         }
       }
     }
   }
   ```

3. Open the Command Palette, run **MCP: List Servers**, and check that `logwell` is running.
4. Open Chat and ask: "What is on my list today?"

If you prefer not to keep the key in `~/.copilot/mcp-config.json`, VS Code can ask for it when you configure the server in VS Code's own `mcp.json` instead. See [MCP configuration](https://code.visualstudio.com/docs/copilot/reference/mcp-configuration).

Claude Code and VS Code keep your access key as plain text in a file in your home folder. Never share or sync that file, and never put a key in a project folder.

## See the steps again, or replace a key

Each key has its own row in **AI apps**. The row shows the name, the app when it differs from the name, the access and the lists, with **Set up** and **Revoke**. **Set up** shows the same steps again, but not the key.

If you need the key again, you cannot see the old one, but you can replace it: choose **Make a new key** on that screen. Logwell asks first. The old key stops working at once. The name, access and lists stay the same.

Then change the key in your app:

- **Claude Code:** open a terminal, paste both lines and press Enter (**Copy command**), type `claude mcp list` and press Enter, and start a new session.

  ```bash
  claude mcp remove logwell --scope user
  claude mcp add --scope user --transport http logwell http://127.0.0.1:27125/mcp --header "Authorization: Bearer <your key>"
  ```

- **Claude Desktop:** in Claude Desktop, open **Settings**, then **Extensions**, then the settings of **Logwell**. Paste the new key over the old one and save (**Copy key**), and start a new chat.
- **VS Code:** open `~/.copilot/mcp-config.json` (on Windows, `%USERPROFILE%\.copilot\mcp-config.json`), replace the `logwell` entry with the one above and save (**Copy text**), then open the Command Palette, run **MCP: List Servers**, and restart `logwell`.

## Take back what an app changed

One request from an app is one step in Undo, however many tasks it changed. Logwell shows no notice when an app changes something.

To take the newest change back, run **Undo last task change**, or press Ctrl+Z (Cmd+Z on Mac) as described in [Undo](tasks.md#undo). The notice names the step and the key, for example "Undone: Edit tasks (by Claude Code)". If you changed something after the app did, your change is undone first.

Logwell keeps the last 50 changes for Undo, until Obsidian closes. Restoring a backup, importing, or a change to the database file from outside, such as by your sync tool, clears them.

Deleted tasks go to the Trash, where you can [restore them](views.md#restore-a-deleted-task) for 30 days. Deleted lists, sections and tags do not go to the Trash. Only Undo brings them back.

## Recent activity

To see what your apps have asked for, open **Recent activity**. It lists the last 200 calls: the time, the key, the tool and how it went.

## Connections and privacy

- **When:** Only while the switch is on, Obsidian is open, and an app on this computer sends a request with a valid key. Logwell sends nothing out by itself. **Download extension** opens a download from GitHub in your browser.
- **To where:** The connection stays on this computer (`127.0.0.1`). But a cloud AI app sends what it reads to its provider's servers to answer you.
- **What is sent:** Only from the lists the key may see:
  - **About your tasks:** titles, statuses, subtask titles, dates, durations, priorities, urgency and importance, repeat rules, created, changed and completed times, internal IDs, internal order keys (in the marker for the next page of results), and linked note paths (plus whether the note exists; a note path can itself say something private).
  - **About your lists, sections and tags:** names, internal IDs and counts.
  - **About Logwell:** today's date, your time zone, your week start, whether the database is read-only and Logwell's version number.
  - **Never sent:** note text, Trash, habits, focus records, backups, other settings or your TickTick token.
- **What is kept:** For this vault on this computer, Obsidian's local storage keeps the switch and the port. Per database, it keeps each key's name, app, access, lists and fingerprint. It also keeps the last 200 calls.
  - Each call has the time, key, tool and result, and the task's ID when there is one.
  - None of this is in your database file or backups. What an app changes is saved there, like your own changes. Your AI app and its provider follow their own rules.
- **Text in tasks:** Task titles and names can hold text you pasted from emails or web pages. Such text can try to mislead an AI app, and a misled app with a **Read and write** key can change or delete what it sees. Give an app only the lists it needs, and **Read and write** only when it has to change them.

If a key is limited to some lists, this is what it sees of your tags and lists:

- It does not see a tag that is used only in other lists. Tasks in Trash also count as using a tag.
- A visible child tag shows its parent.
- Tags that no task uses are visible as long as the key can see at least one list.
- If you delete a list, its tasks move to Inbox, so a key that can see Inbox then sees them.
- A key whose chosen lists are all deleted sees nothing.

## Stop it

You can cut an app off at any time.

- **Remove one app:** choose **Revoke** on its key. It stops at once.
- **Stop everything:** turn off **Allow AI apps on this computer**. The connection closes at once.

## Common problems

| Problem | What to do |
| --- | --- |
| The app cannot connect. | Open Obsidian, check that the switch is on, and that the port in your app matches Logwell's. |
| Dragging the extension onto Claude Desktop does not work (Windows). | Press Win+R and run `claude-desktop.exe "<path to the file>"`, or open **Settings**, **Extensions**, **Advanced settings**, **Install Extension** in Claude Desktop. |
| Logwell says the port is in use. | Change **Port** in Logwell, then change it in your apps too. In Claude Desktop, set the **Port** field in the Logwell extension's settings (not an address). Two vaults that are open with the switch on need different ports. |
| The app says unauthorized (or in Claude Desktop, "Logwell did not accept the access key"). | The key is wrong or removed, or you switched to another database. Each database has its own keys, so switching back makes the old key work again. Otherwise make a new one and paste it into your app: **Set up**, then **Make a new key**, if the key is listed, or **New access key** if it is not. |
| The app says "No Logwell database is open." | Open or create an active Logwell database in Obsidian. If the database file is damaged with no valid backup, recover it first. |
| A list or task is not found. | Check the lists chosen for the key. |
| Claude Code says `logwell` already exists. | Run `claude mcp remove logwell --scope user`, then the add command again. |

For every tool and field, see the [AI apps tool reference](ai-apps-tools.md).
