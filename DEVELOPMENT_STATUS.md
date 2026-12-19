# Development status

Last updated: 18 December 2026.

| Phase | Status |
| --- | --- |
| 0. Reference analysis and planning | Done |
| 1. Electron foundation | Done |
| 2. Projects and conversations | Done |
| 3. Providers and accounts | Claude Code and GitHub Copilot done. ChatGPT (through Codex) for just asking. Ollama and OpenRouter not started. |
| 4. Conversation continuation | Done, for Claude Code |
| 5. Several agents | Done, for Claude Code |
| 6. Infinite canvas | Done |
| 7. Developer tools | Done |
| 8. Workflows | Done, for Claude Code |
| 9. Release | Done, except signing (needs a certificate), an update address, and Windows 10 |

## Phase 0: reference analysis and planning

Done:
- [docs/REFERENCE_ANALYSIS.md](docs/REFERENCE_ANALYSIS.md), [docs/FEATURE_MATRIX.md](docs/FEATURE_MATRIX.md), [docs/Smurfy_ARCHITECTURE.md](docs/Smurfy_ARCHITECTURE.md), [docs/DEVELOPMENT_ROADMAP.md](docs/DEVELOPMENT_ROADMAP.md).
- Morphy was studied from its public docs (30 pages) and release notes. **It was not reverse engineered**: its license forbids
  unpacking or decompiling it, and the brief limits analysis to public and observable material. See the analysis document.
- Claude Code was checked on this computer (version 2.1.347). An empty `CLAUDE_CONFIG_DIR` reports signed out, so one folder
  per account isolates accounts as Anthropic documents. Its stream output includes a `rate_limit_event` with utilization and reset time.

## Phase 1: foundation

Done:
- Electron 45, electron-vite, React 19, TypeScript, Tailwind CSS 4, Zustand.
- Secure window: context isolation, sandbox, no Node in the page, strict CSP, own `smurfy://` protocol, navigation and permission lockdown.
- Typed IPC contract with zod validation and a sender check on every call.
- SQLite (better-sqlite3 and Drizzle) with migrations applied once each at startup.
- Interface: sidebar, top bar with breadcrumbs and search, resizable sidebar and side panel, status bar, command palette, dialogs, toasts.
- Light and dark themes from one token list, following Windows by default. Theme, panel sizes and defaults saved as settings.
- Logo and icons from the supplied artwork (`resources/brand/`), cleaned by `scripts/brand-assets.cjs`.
- Packaging with electron-builder and Electron fuses.

## Phase 2: projects and conversations

Done:
- Link a project folder (folder picker or typed path). Refuses missing folders, files, relative paths and duplicates (case-insensitive).
- Project page: path, git branch and changed-file count, open folder, open in VS Code, Cursor or the default app, rename, remove (keeps the folder and conversations).
- Project instructions, saved automatically.
- Side panel: the current project's files (expandable, click to open in the editor), and an activity log.
- Conversations: create, rename, pin, move between projects, delete to Trash with Undo, restore, delete permanently, removed for good after 30 days.
- Messages saved in order. Conversations name themselves from the first message. Everything survives restarts.
- Search with Ctrl K: conversation titles, message text (SQLite FTS5, prefix matching, highlighted snippets) and projects.
- Per-conversation permission setting (Read only or Edit files), stored for Phase 3.

## Phase 3: providers and accounts

Done, for Claude Code:
- Finds the Claude Code on this computer, shows its version, and explains what to do if it is missing or too old.
- Several accounts side by side, each in its own folder, signed in through Claude Code's own browser page. Rename, default, sign out, remove.
- Warns when a second account turns out to be the same one.
- Plan usage (5 hours and week) with reset times, updated with every reply. Shown in Accounts and the top bar.
- Live replies with the steps Claude takes, Stop, and one conversation remembered across messages.
- Account, model and permission per conversation. Read only is the default.
- Changing accounts in the middle of a conversation carries it along and leaves a note in it.
- Ten separate causes for a failed reply, each with its own explanation and next step. Only a real plan limit is treated as a limit.
- Project instructions reach every conversation, including changes made while one is running.
- Asks before closing while agents work. Recovers cleanly after a crash.

Not done in this phase:
- **Codex, Ollama, OpenRouter, OpenCode and Antigravity.** The adapter contract is ready for them. GitHub Copilot was added later, see below.

## Phase 4: conversation continuation

Done:
- Every reply that may edit records the files it changed. Click one to open it in your editor.
- A handover brief for unfinished work: the request, what is done, what may be half done, changed files. Readable in the conversation.
- At a limit: continue on another account, or continue by itself when the limit resets. Cancel at any time.
- Automatic switching, off by default, only between accounts you include.
- After a crash or forced close: finds the files that were touched, and tells the next reply what was cut off.
- The Files panel refreshes when an agent changes files.

Not done:
- Attachments, and changing to a different AI provider mid-conversation (there is only one provider so far).

## Phase 5: several agents

Done:
- Approve or refuse single actions, with the exact command or text shown, and a reason the agent hears. "Every time" for one command or one site.
- A new permission setting, Ask first. A Windows notification when an agent needs you and Smurfy isn't in front.
- Separate copies (git worktrees), so several agents can change one project at once. Bring changes in, or discard the copy.
- Undo and put back the file changes of a reply, for 14 days, with or without git.
- Agents can give tasks to other agents. You approve each, and the report goes back by itself.
- An Agents page: what each agent is doing, and every question waiting for you.

Not done:
- Giving a task from one conversation to another by hand. You can start a conversation yourself, or ask an agent to assign it.
- Resolving conflicts inside Smurfy. If a copy's changes don't fit, it names the files and changes nothing.
- A separate copy has no ignored files (`node_modules`, `vendor`, `.env`), so an agent may need to install dependencies there.

## Phase 6: infinite canvas

Done:
- Several canvases, each with conversations, projects, notes and groups. Positions, sizes, arrows and the view are saved.
- Cards that work: click into a conversation card and chat, approve and pick models right there.
- Move, resize, select several, group, color, connect with named arrows, undo and redo. New cards never cover others.
- Tasks between agents appear as arrows by themselves.
- Focus: any selection fills the window. Split view: any two pages side by side.
- Drag conversations and projects in from the sidebar, and move a conversation to another canvas.
- Text typed but not sent now survives leaving a conversation, until the app closes.

Not done:
- Web pages, terminals and live data cards on the canvas.
- Saved focus views. A focus lasts until you leave it (it does survive a restart).

## Phase 7: developer tools

Done:
- **Files.** Browse and read a project's files, with line numbers and colors. Images show as images. Edit opens the file in your editor.
- **Changes.** What changed since the last commit, staged and not, line by line. Stage, unstage and commit, with your own git name, hooks and signing.
- **Terminal.** Real shells (PowerShell, Command Prompt, Git Bash, PowerShell 7 if installed) in the project's folder, several at once. They keep running while hidden.
- **Browser.** Tabs for localhost and the web, back, forward, reload, developer tools, open in your own browser. Ctrl-click a localhost address in a terminal to open it.
- Every panel opens in the side panel, or in half of the window beside a conversation.
- For a conversation that works in its own copy, files, changes and terminals are those of the copy.

Not done, on purpose or for later:
- Editing files inside Smurfy, discarding changes, pushing, pulling and switching branches. Use your editor or a terminal.
- Downloads, and passwords or extensions, in the built-in browser. Open the page in your own browser for those.
- Terminals and web pages as cards on the canvas.
- Terminals don't survive closing Smurfy, and Smurfy doesn't ask before ending them when you close the whole app. It does ask when you close one terminal.

## Phase 8: workflows

Done:
- **A visual editor.** Steps from top to bottom, connected by arrows. Add, move, connect, remove, undo. Steps side by side run at the same time.
- **Three kinds of steps:** an agent with its own task, rights, account and model; a command, such as your tests; and your approval.
- **Conditions.** A step starts only when every step before it is done. Done can mean: the agent confirms it (with a tool made for that), files were changed,
  the result contains a text, a file exists, you approve the result, or any of these together. A command must also end with code 0.
- **When a step fails:** try again with the reason (up to 5 times), then stop, go on anyway, or send the work back to an earlier step with the failed step's output.
- **Approvals.** Commands ask before they start, unless you switch that off for a step. Any agent step can ask too. At a review you approve, ask for changes, or stop.
- **Runs** are shown live on the same picture and kept. A run that failed or was stopped can be resumed; finished steps are not repeated.
- A ready-made workflow, “Build a feature”: requirements, backend, frontend, testing, your final review.
- Safety nets: at most 60 starts of agents and commands per run, no retries for problems only you can fix, and nothing continues by itself after a crash.

Not done, or different from what you may expect:
- Agents of a workflow work in the project folder itself, not in a separate copy. Steps that change files wait for each other, also when they are drawn side by side.
  Undo works for every reply.
- Steps can't be skipped depending on a result (no “if this, else that”), and workflows can't start on a schedule or when something happens.
- Conversations you start yourself can change files while a command step runs. Only workflow steps wait for that.
- If Smurfy itself is killed (Task Manager, a power cut to the app), a command that was running may keep running. Closing Smurfy normally ends it.
- At a plan limit the workflow waits. You choose in that step's conversation whether to go on with another account or after the reset.

## Phase 9: release

Done:
- **Security review.** Four problems found and fixed, see “Security review” below. No known weaknesses in anything that ships (`npm audit --omit=dev`).
- **Speed review**, with 2,000 conversations and 100,000 messages. See below.
- **Updates** from inside Smurfy: it tells you, you download, you restart. Tested from 0.9.0 to 0.9.1 with a real installer and a local server.
- **Copies of the database**, daily and before every upgrade, with restoring at startup if the database is damaged.
- **Recovery:** a crashed window reloads while agents go on working, a broken page doesn't empty the window, and unexpected errors are logged.
- **A release script** that tests, builds, packs, signs if it can, and checks the result. The installer is 8 MB smaller and contains no files from the compiler.
- Licenses of all 138 packages that ship, collected automatically and shown from Settings.

Not done, because it needs you:
- **Signing.** It needs a certificate that only you can buy. The script is ready for one but has never signed anything.
- **An update address.** Until you choose one, installers are made without updates, and Settings says so.
- **Windows 10**, and a second computer. Everything was tested on one Windows 11 computer.

### Security review

| Found | Fixed by |
| --- | --- |
| **A `git.exe` inside a project folder was started by Smurfy** when that project was opened. Windows looks in the working folder first. | Every program is started by its full path |
| **A project's git settings could start a program** when Smurfy read its status (`core.fsmonitor`) | Switched off for everything Smurfy does by itself |
| **“Open” ran scripts and programs** (`.bat`, `.js`, `.exe`) if the editor was set to Windows' default app | Scripts open as text, programs are shown in their folder |
| The installer contained compiler leftovers with the Windows user name in them | Left out of the package |
| Known limit: when an agent works in a project, Claude Code follows that project's own settings, which can run programs | The dialog for linking a folder says to link only folders you trust |
| Known limit: 17 reports (16 moderate, 1 high) about tools that build Smurfy | None of it ships. Two of the fixes would need older major versions of the tools. |

### Speed review

| With 2,000 conversations and 100,000 messages | Before | After |
| --- | --- | --- |
| Open a conversation with 1,500 messages | 1.8 s | 0.2 s |
| Open the list of conversations | 2.0 s | 0.3 s |
| Agents list, reloaded at every step of an agent | 322 ms | 29 to 47 ms |
| Search for a word that is in every message | 597 ms | 164 to 220 ms |
| Slowest key press in that long conversation | 95 ms | 35 to 54 ms |
| Memory, all processes together | 836 MB | 493 to 571 MB |
| Start until usable | 1.4 s | 1.2 to 1.5 s |

## Next version: working like an editor

Done:
- A reply ends with Claude Code's answer, even when Claude Code stays open for a program it started in the background, such as a dev server. Before, such a reply showed "Writing" until it was stopped.
- Programs agents leave running are listed in the status bar, each with Stop. Kept across restarts, and stopped only if Windows still has the same process.
- Right-click menus on projects, conversations, canvases, files and canvas cards. Cut, copy and paste in text boxes.
- The sidebar collapses to icons (Ctrl B).
- Folders for one conversation, also inside its working folder. Folders dragged in from File Explorer: onto the sidebar, a canvas or a conversation. Browse for a folder on a canvas.
- Ctrl P to go to a file (and line), search in the files, Ctrl / for every shortcut.
- Save a conversation as Markdown or PDF. Saved prompts. Choose several conversations to move, delete or restore them together.

Not done:
- Dragging a folder from File Explorer is not covered by the automatic tests: they can't drag from outside the window.
- The list of programs left running knows only those of Claude Code, and only those it still runs when its answer is complete.

## Version 0.11: the message box

Done:
- Every model Claude Code and Copilot offer, with the efforts each one has, read from the programs themselves.
- Auto, with Claude Code's own safety check.
- A context meter with what fills the memory, and compacting on request. Claude Code's automatic compacting shows as a step.
- Photos and files in messages: the + button, dropping and pasting. Up to 10 more folders for a project.
- A guide in simple words, in the app and in [docs/HOW_TO_USE.md](docs/HOW_TO_USE.md).
- `npm run practice`: a separate copy with a pretend Claude, to try a plan limit.

Not done, or not possible:
- **Copilot can't compact on a plan with only its automatic choice of model** (seen with 1.0.83): it asks GitHub for the model by name, which that plan refuses. Smurfy says so.
- Skipping every permission check is left out on purpose. Anthropic recommends that only for isolated machines.
- The Files and Changes panels show a project's main folder only.
- A file path written as `@"path"` in a prompt is read by Claude Code without a question. That also holds for text one agent passes on to another.

Bugs found by testing and fixed:
- Menus were drawn inside the box they belong to, which cut them off in a short list such as Trash. They are now drawn on top of the page.
- **Smurfy showed the Copilot model you picked, also when Copilot had used another one.** It now reads which one answered.
- A development run gave the installed Smurfy the Electron icon on the taskbar, because both used the same identity.

## GitHub Copilot

Done:
- Finds the Copilot CLI on this computer, its version and its models, and tells whether it is signed in, without using any of the plan.
- Conversations with live replies, steps, changed files, undo, separate copies, Stop, and memory across messages.
- The same permission settings as for Claude, except Auto, decided by Smurfy.
- Changing between Claude and Copilot in the middle of a conversation, and a choice for new ones.
- Workflow steps with either, including the tool for confirming a step.

Not done, or not possible:
- **Adding a second Copilot account has not been tested with a real sign-in.** It needs you in the browser. With the stand-in it works.
- Copilot doesn't tell how much of the plan is left or when it resets, so “Continue when it resets” isn't offered.
- Copilot can't be signed out from outside. Removing the account deletes its folder; take back its access on github.com if you want that too.
- Moving by itself to another provider at a limit. Automatic switching stays between accounts of the same provider.
- The way Copilot talks to other programs is a preview, so an update of Copilot can break this. `npm test` shows it, because it uses the real program.

## Version 0.13: ChatGPT

Done:
- ChatGPT with your ChatGPT account, through OpenAI's Codex (0.179.0) started as its app server, the official way for other programs. Smurfy sees no token.
- **Chat only:** commands, code, the browser, the computer, apps, plugins, hooks and image tools are switched off, Codex's coding instructions are replaced by
  those of a general assistant, and it runs read-only with approvals that are always refused. Your own Codex tool servers (MCP) are switched off per conversation.
- **Ask ChatGPT** on the home page. Models and efforts from Codex (the plan decides which), photos, the text of text files, memory across messages,
  compacting, the plan's usage and its reset time, limits that wait for the reset, a second account with OpenAI's sign-in page.

Not done, or not possible:
- **Web search.** Real models reach it only through Codex's code runner, which stays off because it runs code. With a plain model it would be there.
- PDF, Word and other non-text files can't be read; ChatGPT is told their names. Making pictures, voice and ChatGPT's memory of you are not there.
- Helper agents (Codex's own) stay possible when you ask for them. They have the same limits and use your plan.
- Workflow steps and tasks: ChatGPT can't confirm a step, so it isn't offered there.
- **A second ChatGPT account has not been tested with a real sign-in.** It needs you in the browser. With the stand-in it works.
- The list of models is the last one Codex gave, not one per account. With a Free and a Plus account it can show models the other plan doesn't have.
- Codex's app server is marked experimental, so a Codex update can break this. `npm test` shows it, because it drives the real program.
- These conversations show up in your own Codex's list of sessions on the "This computer" account, not on chatgpt.com.

Bugs found by testing and fixed:
- After compacting with a provider that can't be asked how full it is, the note said "to 0 tokens". It now says the number comes after the next reply.

## Test results

Run on 18 December 2026 for 0.13.0, with Codex 0.179.0:

| Check | Result |
| --- | --- |
| `npm run typecheck` | Pass |
| `npm test` | 270 tests; all pass. A terminal test failed once under load and passed alone twice. |
| `npm run test:e2e` | 16 of 16 scenarios pass, ChatGPT included |
| The real Codex program with a scripted model: answers, instructions, pictures, file text, memory in a new process, a missing conversation, compacting, failures, stopping | Pass. The only tools it offered the model: sending a message, web search. Its tool server never started, and nothing was written. |
| Real ChatGPT account (Free) through the built app: read the letter and color of a photo and the day in a text file, refused to create a file (none appeared), remembered the first message, compacted, showed the plan and usage | Pass, twice. Test conversations deleted from Codex afterwards. |

Earlier results:

Run on 16 December 2026, Windows 11, Node 24.20, Electron 45.7, Claude Code 2.1.347 and 2.1.348.

| Check | Result |
| --- | --- |
| `npm run typecheck` | Pass |
| `npm test` (Vitest) | 239 of 239 pass |
| `npm run test:e2e` (built app, stand-in for Claude Code) | 13 of 13 scenarios pass |
| Canvas with 300 cards, all measured in the built app | Moving and zooming: 17 ms per frame (60 a second). Dragging with all 300 in view: 17 ms typically, 33 ms at worst for 95% of frames. |
| Real Claude Code through the built app: read a file, answer, remember it in the next message | Pass |
| Real Claude Code, Edit files: changed a file, waited for approval before running code, ran it once approved | Pass |
| Real Claude Code: undid that reply, then handed a task to a second agent and used its report | Pass |
| Packaged `Smurfy.exe` finds the real account, starts in 1 second, closes in half a second | Pass |
| REA: fuses on the packaged exe | Run-as-Node, NODE_OPTIONS and `--inspect` off. Archive integrity and load-only-from-archive on. |
| Real Claude Code (Haiku) in a four-step workflow: two steps confirmed and passed the report on, the third said it could not be completed, the fourth did not start | Pass |
| Packaged `Smurfy.exe`: a workflow of commands, the app killed in the middle, restarted, resumed | Pass. Nothing continued by itself, and finished steps were not repeated. |
| Install, update and remove a separate test edition on Windows 11: silent install, a changed download refused, the good one installed, data kept, removed with its shortcuts | Pass |
| The window crashed on purpose while an agent was writing | It came back within seconds, and the reply was complete |
| Real GitHub Copilot (GPT-5 Mini) through the built app: read a file, changed it after a yes, remembered the old word, finished a workflow step | Pass |
| The real Copilot program with a scripted model: permissions, refusals, files outside the project, resuming, stopping, failures, waiting 4 minutes for an answer | Pass |
| Eleven deliberate breaks in the Copilot rules | Ten caught. The last is a second line of defence, which now has a test of its own. |
| Windows shows the Smurfy logo for the installed app, also after a development run showed a notification | Pass. With the old shared identity it showed the Electron logo. |
| The real Claude Code program with a scripted API: models, effort, Auto allowing and refusing, pictures, other folders, context, compacting | Pass |
| Real accounts, Claude (Haiku) and Copilot: read a letter and color from a photo, wrote a file, showed the context | Pass. Claude compacted; Copilot can't on the free plan. |
| Dev server started in a terminal, opened in the browser panel by Ctrl-clicking its address | Pass |
| A web page in the browser tries to reach Smurfy, Node, local files, the microphone, notifications and downloads | All refused |
| Packaged `Smurfy.exe`: PowerShell, Command Prompt and Git Bash answer, a dev server shows in the browser, closing with a terminal open takes 0.9 s and leaves nothing running | Pass |
| Fourteen deliberate breaks in the account, limit, handover, approval, copy and task rules | Each caught by a test |
| Six deliberate breaks in the update, backup and file-opening rules | Each caught by a test |
| Eleven deliberate breaks in the workflow rules | Each caught by the test written for it. One needed a better test first. |
| Nine deliberate breaks in the terminal, browser and git rules | Six caught at first. The other three led to two better tests and one removed feature, see below. |

**Not tested with the real program:** signing in to a second account (it needs you, in the browser), reaching a real plan limit,
and therefore a real handover between two accounts. All are tested with the stand-in, which repeats Claude Code's recorded or documented output.

Bugs found by testing and fixed:
- **Agents couldn't read any file** when a project path contained a Windows short name (`JHONVI~1`). Only the real Claude Code showed this.
- **The window froze for up to 30 seconds** the first time Claude Code ran after updating itself, while Windows scanned the new file.
  Programs now start in a worker thread.
- **An added Copilot account used the sign-in of “This computer”,** although it had a folder of its own. Found before release by a test with the real program.
- **Smurfy would not have started from its normal install folder on this computer.** Google Antigravity's sandbox has put a permission on the user profile that the current Electron can't
  deal with. The installer now sets the missing permission on Smurfy's own program folder.
- A conversation sometimes opened at its oldest message instead of its newest.
- Stopping and resuming a workflow at the same moment could take the old reply for the new one. Replies from before a restart of the step are now ignored.
- Arrows of a selected step covered other steps and blocked clicks on them.
- **Closing Smurfy hung for up to two minutes** when a web page was open. The browser touched the window after it was gone.
- **Closing a terminal would have ended an editor started from it**, with unsaved work. Now only programs that use the terminal end with it.
- Text colors and scroll bars in the terminal were blocked by Smurfy's own content policy. They now use a route the policy allows; the policy is unchanged.
- File paths in the side panel came out wrong for the same kind of short names, and for junctions.
- Project cards showed 0 conversations. Drizzle writes column names unqualified in a single-table select, so a subquery compared the wrong `id`.
- A global focus style overrode text boxes' own focus border, which drew a double ring.

REA also showed that the package shipped all of Drizzle ORM (2,103 files). Drizzle and zod are now bundled into the main
script, so the archive holds 132 entries.

## Known limitations

- **Claude Code and GitHub Copilot are connected for work, and ChatGPT for chatting only.**
- A reply takes about 5 to 15 seconds to begin. Most of that is Claude Code starting and running your own start-up hooks, once per message.
- Claude Code's own settings, hooks and plugins apply to Smurfy's conversations on the "This computer" account, as they do in your terminal. Added accounts start without them.
- The installer is **not code-signed**, so Windows SmartScreen warns on first run. Signing needs a certificate.
- PowerShell 7 isn't installed on this computer, so that one shell choice is untested.
- The name "Smurfy" is close to a registered trademark. Check before publishing (see the reference analysis).

## Next

- **Decide where updates come from,** and whether to buy a certificate. [docs/RELEASING.md](docs/RELEASING.md) explains both.
- **More providers.** Ollama (runs on this computer, no account) and OpenRouter. ChatGPT for project work, with approvals, if wanted.
