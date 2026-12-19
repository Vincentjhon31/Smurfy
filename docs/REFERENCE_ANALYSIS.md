# Reference analysis: Morphy by Apers

Reviewed 16 December 2026. Morphy version current at the time: 0.2.6 (released 15 December 2026).

## How this analysis was done

| Source | Used | Notes |
| --- | --- | --- |
| Public features page, docs (30 pages) and release notes on appmorphy.com | Yes | Primary source. Every "confirmed" statement below comes from here. |
| `LICENSE.txt` in the local install | Yes | Read to find out what analysis is allowed. |
| File and folder names in the install folder | Seen once | A directory listing was taken before the license was read. No file contents were opened except `LICENSE.txt` and a keyword search of `THIRD-PARTY-NOTICES.txt`. Nothing in Smurfy is based on that listing. |
| Morphy's program code (`app.asar`, host scripts, executables) | **No** | See below. |
| Running the Morphy app | No | Not needed, the docs cover the behavior in detail. |

### Why Morphy was not reverse engineered

The request was to use the REA reverse-engineering tool on the local install. Morphy's license says users may not
"decompile, disassemble, unpack or otherwise reverse engineer it", except where law expressly allows it. The project
brief (`prompt.md`, section 1 and 2) sets the same limit: public documentation, observable behavior, and user-provided
material only, with no extraction of source code or protected implementation details.

So REA was not run on Morphy. This costs little: the public docs describe features at a level of detail that static
analysis of minified code would not improve on. It also keeps Smurfy clean, because no Smurfy developer (human or AI)
has seen Morphy's code. REA is used instead to audit **Smurfy's own** packaged build.

If you want deeper reference material later, the safe options are screenshots you take yourself, or written permission
from the author.

## What Morphy is (confirmed)

A desktop app for Windows, macOS and Linux that shows AI agent chats, notes and small live cards on infinite canvases.
It has no AI of its own. It drives AI tools the user already has, signed in on the user's computer.

Core ideas:

- **Work is files.** Chats, notes, canvases and cards are files inside one folder, the "vault". Canvases use the open JSON Canvas format.
- **A project is a linked folder.** A vault folder linked to a code folder. Chats inside it work in that code folder.
- **Every chat is a full agent** with its own AI, model, effort, permissions and folder.
- **Canvases only show things.** Removing a chat from a canvas never deletes the chat.
- **A built-in assistant** can create chats, cards, flows and plugins.

## Major workflows (confirmed)

### Connecting AI providers
Settings lists each AI with a status: not installed, not connected, connected, can't start, couldn't check. Claude Code
is bundled. Codex, Copilot, Antigravity, Grok, OpenCode, Hermes Agent and Junie use their own installed command-line
tools. OpenRouter, Ollama and custom OpenAI-compatible APIs are run through the Codex CLI. Any agent that speaks ACP
(Agent Client Protocol) can be added.

### Multiple accounts
Available for Claude, Codex, Grok and OpenCode. The user signs in to a second account, and both are kept. Sign-ins are
copied into Morphy's data folder and encrypted with the operating system's secure storage. Switching is computer-wide
by default, so it also changes the account used by the CLI in the user's own terminal. A project or a single chat can
keep its own account.

### Hitting a usage limit
Default: the chat asks, offering "switch to the other account" or "send when the limit resets". Optional: switch
automatically, choosing the account that has not hit its limit and was used longest ago. Switching waits for agents
still working. Chats pinned to an account never switch by themselves.

### Changing AI in the middle of a chat
The conversation stays on screen. The next message carries along at most the newest 24 messages, with an estimate of
the tokens this adds. The user can choose to start fresh.

### Permissions
Per chat: No guardrails, Auto (Claude only), Edits only, Ask first, Read only. Requests show Allow, Always and Deny.

### Keeping agents apart
"Its own copy" gives a chat a git worktree on its own branch. Changes are brought back on request.

### Reviewing and undoing
Each finished turn shows files changed with line counts, and tests or builds it ran. Undo restores the files from
before the turn without needing git in the project.

### Canvas
Pan, zoom (15% to 250%), minimap, groups, multi-select, full screen, notes, pictures, web pages, terminals and sketches
as cards. With more than 12 chats it draws only what is near the viewport and simplifies cards when zoomed far out.

### Focus, flows, dock
- Focus tiles selected chats on one screen and saves that as a view.
- Flows join chats and cards with arrows. Arrows can wait for all, take the first, ask the user, match PASS or FAIL, or apply a script.
- The side dock has a terminal, browser and file viewer per project.

### Plans
Free tier with limits (3 agents at a time, 2 linked folders, 3 HTML cards). Pro removes limits and adds flows, remote
control, scheduling, web page cards and others.

## Assumptions, not confirmed

These are reasonable guesses. They are not facts and no design decision depends on them.

- The canvas engine Morphy uses.
- How it detects usage limits for each provider.
- How it stores undo snapshots.
- How its processes are split up internally.

## What Smurfy does differently on purpose

| Topic | Morphy | Smurfy | Why |
| --- | --- | --- | --- |
| Storage | Files in a vault folder | Local SQLite database with full-text search | Required by the brief. Gives reliable history, search and relations. |
| Claude accounts | Copies sign-ins and swaps them computer-wide | One separate Claude config folder per account, created and used by Claude Code itself | Anthropic documents this method. Smurfy never reads or stores a token, and your terminal's account is never changed. |
| Limit reached | Switch accounts (ask or automatic) | Ask by default, with a saved handover summary, file-change record and duplicate-work guard | Required by the brief, section C. |
| Look | Wallpapers, mascot, skins | Quiet tool interface around the user's violet ribbon-S logo. Violet means working, amber means it needs you. | Original identity. |
| Scope | Cards, plugins, marketplace, mascot, leaderboard | Not planned | Outside the brief. |

## Name check

"Smurfy" is close to "The Smurfs", a registered trademark. That does not matter for private use. Check it before
publishing the app, and avoid blue characters, white hats and mushroom houses in the branding. The chosen logo, a violet
folded-ribbon S, avoids all of these.
