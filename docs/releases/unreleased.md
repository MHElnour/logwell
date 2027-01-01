# Unreleased

<!--
Changes that are not released yet. `npm version` moves the entries into docs/releases/<version>.md and puts this
template back.

Rules
- Every change a user can notice adds a line in the commit that makes it. Tests, refactors and documentation of
  internals are not user-visible: no line.
- Put the line under one of the sections below, and delete nothing: empty sections are fine.
- A patch release (0.x.Y) may contain only Fixed and Security. Added and Changed need a minor release.
- Credit the reporter and name the issue when a change comes from a GitHub issue:
  - (#12) Fixed the calendar showing a task twice on the day it repeats. Thanks to @user for reporting.
- A change that does not come from an issue has no number and no thanks.
- Write for someone who uses the plugin: what they see now, not how the code changed.

Sections: Added, Changed, Fixed, Security (Removed is also accepted, for a minor release).
-->

## Added

- (#385) You can pin up to 5 tasks to a small panel beside your notes. Choose **Pin** in a task's menu, or run **Open pinned tasks**, and drag the panel wherever you like.
- (#385) A small companion visits the **Logwell pinned** panel: it sits by a pinned task for a few minutes and cheers when you complete it. The **Companion** button in the panel's header chooses **Stub**, **Acorn**, **Drop**, **Newt** or **None**.
- (#282) A connected AI app can now change your tasks, with a new access key set to **Read and write**.
- (#382) Calendar sync works with more than one calendar. Choose **Add calendar…** in the settings. Every connected calendar gets all your scheduled tasks, and a change in one reaches the others.

## Changed

- (#381) The filters on the **Search** page are now a row of buttons under the search box, and each one opens a small card instead of a system dropdown. **Show filters** is gone, and **Clear** above the search box resets the filters.
- (#382) The first start makes a **Before upgrade** backup, then upgrades your database once.
- (#382) Update Logwell on all your devices. A device still on 0.8.0 opens the upgraded database read-only until you do.
- (#382) Calendar sync notices and windows name the calendar they are about, such as "iCloud calendar".
- Logwell is now under the GPL-3.0 license instead of MIT. It stays free and open source, and nothing changes in how you use it.
- (#282) **New access key** now says that Logwell never sends note text to an AI app. An app that can open files on your computer can still read your notes by itself.
- (#282) A connected AI app can make as many calls as it needs. The limit of 120 calls a minute is gone.
- (#282) The description of the Claude Desktop extension now says that it can also change tasks. An installed extension keeps working, so you do not have to install it again.
- (#344) A short list, such as **List** in the Quick add task window, now opens in the same small card as elsewhere in Logwell instead of your system's dropdown. The same goes for the choice a Quick Add chip asks you to make and for **On the** in a custom monthly repeat.
- (#344) Linking a note now opens a small card beside the button, in the task details and in Quick Add, instead of Obsidian's search window. It searches note names and shows each note's folder at the right. Typing a folder name no longer finds notes.
- (#344) **Move to list…** in the row menu now opens a second menu with your lists, the task's own checked, instead of a search window.

## Fixed

## Security
