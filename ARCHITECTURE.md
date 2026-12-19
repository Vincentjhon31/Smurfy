# Smurfy architecture (current)

This describes the code as it is now, with Claude Code and GitHub Copilot connected, ChatGPT for chatting, conversations that continue after a limit, several agents at once, an infinite canvas, developer tools, workflows, and updates (Phases 3 to 9). The full target design is in [docs/Smurfy_ARCHITECTURE.md](docs/Smurfy_ARCHITECTURE.md).

## Processes

```
main process (Node)                         renderer (Chromium, sandboxed)
src/main/index.ts                           src/renderer/src/App.tsx
 ├─ window, smurfy:// protocol, CSP          ├─ Sidebar, TopBar, Dock, StatusBar
 ├─ ipc/router.ts  ◄── invoke ──────────┐    ├─ pages/ Home, Project, Conversation,
 │   checks the sender, validates input │    │         Conversations, Settings
 └─ services/                           │    ├─ CommandPalette, Overlays (dialogs, toasts)
     ├─ projects       ─┐               │    └─ stores/app.ts (Zustand)
     ├─ conversations   ├─ db/ SQLite   │
     ├─ search          │   (Drizzle)   └── src/preload/index.ts: window.smurfy = { invoke, on, platform }
     ├─ settings        │
     ├─ activity       ─┘     events ──► renderer (run.text, run.message, accounts.changed, signin.changed, ...)
     ├─ workbench (files, git changes), terminals ──► node-pty
     ├─ workflows, workflow-runs ──► runner (agents), providers/process.ts (commands)
     ├─ accounts ──► providers/registry.ts ──► providers/claude-code/ ──► providers/process.ts
     └─ runner   ──┘                                                        │ worker thread
                                                             providers/process-worker.ts ──► claude.exe
```

## Request path

1. A page calls `call('projects.create', { name, rootPath })` from `src/renderer/src/lib/api.ts`. The call is typed from the contract.
2. The preload forwards it only if the channel is in `src/shared/channels.ts`.
3. `src/main/ipc/router.ts` refuses it unless it comes from the app's own top-level page (`smurfy://app/`).
4. The router validates the input with the channel's zod schema from `src/shared/ipc.ts`.
5. The handler in `src/main/services/index.ts` calls a service. A `UserError` becomes a readable message. Any other error is logged and reported as a generic failure.
6. The result comes back as `{ ok: true, data }` or `{ ok: false, error }`, and `call()` turns an error into a thrown `Error` for the page.

To add a call: add its schema to `ipcInputs` and its result type to `IpcOutputs` in `src/shared/ipc.ts`, add the name to
`src/shared/channels.ts`, then add the handler. TypeScript fails until every channel has a handler, and
`tests/ipc-contract.test.ts` fails if the two channel lists differ.

## Providers and runs

| Part | File | Job |
| --- | --- | --- |
| Contract | `providers/types.ts` | What every provider adapter offers, and the events all of them are translated into |
| Claude Code adapter | `providers/claude-code/` | `command.ts` finds the program, builds its arguments and environment. `parser.ts` reads its JSON output. `errors.ts` decides why a run failed. `index.ts` ties them together. |
| Process launcher | `providers/process.ts`, `process-worker.ts` | Starts programs without a shell, in a worker thread |
| Accounts | `services/accounts.ts` | Accounts, sign-in, usage, the default |
| Runner | `services/runner.ts` | Sends a message, streams the reply, stops it, records how it ended |

| Changed files | `services/changes.ts` | Compares the folder before and after a run that may edit |
| Handover | `services/handover.ts` | Builds the brief and the earlier messages a new session is given |
| Continuation | `services/continuation.ts` | Automatic switching, and continuing when a limit resets |
| Bridge | `services/bridge.ts` | A small MCP server on 127.0.0.1 through which a running agent asks for approval and hands out tasks |
| Approvals | `services/approvals.ts` | Questions waiting for the user, and "every time" answers |
| Separate copies | `services/copies.ts` | One git worktree per conversation that wants one |
| Undo | `services/undo.ts` | Snapshots before and after each reply, in a private store |
| Git and snapshots | `services/git.ts` | Runs git without hooks; takes a snapshot; applies a difference all or nothing |
| Tasks | `services/tasks.ts` | Work one agent gives to another, and its report |
| Overview | `services/agents.ts` | The state of every agent, for the Agents page |

How a message runs:

1. The runner picks the account (the conversation's own, or the default), checks that it is signed in, and resolves the project's real path.
2. It saves the user's message and an empty reply marked `streaming`.
3. The adapter starts `claude -p --output-format stream-json` in the project folder. The prompt goes in on stdin, never on the command line.
4. Text reaches the window every 40 ms as `run.text` with its position in the reply, and the database every second.
5. When the program ends, the reply is marked `complete`, `stopped` or `failed`, with the reason.

Decisions worth knowing:

- **Sessions.** Claude Code remembers a conversation by session id. A session is resumed only by the same account in the same folder.
  Otherwise, or if Claude Code no longer has it, a new session starts with the newest messages carried over (up to 40,000 characters),
  including which actions were already completed.
- **Handover brief.** Built from saved records, never by asking an AI, because at a limit there may be nothing left to ask with. It covers every
  unfinished reply since the last complete one: the request, finished actions, actions cut off halfway, and changed files. It is sent when a new session
  takes over unfinished work, and to a resumed session if the app was closed in the middle of a reply.
- **Changed files** come from comparing modified time and size of every file before and after, skipping folders such as `node_modules` and `vendor`.
  It needs no git and sees changes made by commands. Changes you make yourself during a run are listed too. Above 20,000 files only the edit tools' own reports are used.
- **Automatic switching** happens only after a real plan limit, only between accounts the user included, each tried once, and never to the same
  sign-in added twice. It stops if the user does anything in the conversation first.
- **Environment.** Inherited `ANTHROPIC_*` and `CLAUDE*` variables are removed. An API key there would outrank the chosen account.
- **Read only** is enforced by which tools exist in the session (`--tools`, `--strict-mcp-config`), not by asking the model.
- **Auto** is Claude Code's own `--permission-mode auto`, where a second model judges each action. Smurfy never uses a mode without checks. A model without the check falls
  back to asking, and a provider without one gets “Edit files” instead (`modeFor()` in `src/shared/types.ts`).
- **Models, efforts and context** come from the programs. Claude Code answers control requests over stream-json (`initialize`, `get_context_usage`), as Anthropic's SDK asks them;
  Copilot lists a model's efforts when a session switches to it. None of it sends a message. Copilot can only describe its context right after a reply, so it is asked then.
- **Compacting** sends `/compact` to the existing session with the same options as a message, so the provider can reuse what it already read.
- **Attachments** (`services/attachments.ts`) are copied to `attachments/<conversation>/<id>/<name>` in the data folder. The page only ever names an id. Claude Code gets them as
  `@"path"` in the prompt, which puts pictures in front of the model; Copilot gets pictures as image blocks and other files by path. The folder may be read without asking, not changed.
- **Several folders.** The others go along with `--add-dir`, or are allowed by `decide()` for Copilot, and count for “one editor per folder”. In a separate copy they can only be read.
- **One editor per folder.** Two conversations that may change files can't run in the same folder. Each can have its own copy instead.
- **Approvals.** Claude Code is started with `--permission-prompt-tool mcp__smurfy__approve`. When it needs permission it calls that tool on the bridge,
  and the call stays open until the user answers. Checked with the real program for waits up to 5½ minutes; its 5-minute idle limit is switched off for these runs.
  The answer "every time" covers exactly one command, or one site, in one conversation, until the app closes or its permission changes.
- **Bridge security.** Each run gets a random token that ends with the run and decides which conversation is speaking. The token travels in the environment,
  not on the command line. Requests from web pages (an `Origin` header, or another `Host`) are refused.
- **Snapshots** are git trees, made without commits and without touching the user's index. A copy starts from a snapshot of the folder, so it includes
  uncommitted work. Bringing changes in applies the difference since the last time, so each change arrives once. Smurfy keeps one reference per copy in the
  project's repository (`refs/smurfy/<id>`) and removes it with the copy. A `smurfy/` branch with commits that aren't merged is never deleted.
- **Undo** uses a separate bare repository in the data folder, so it works without git in the project. Its first snapshot of a folder takes about 3 seconds
  per 1,000 files, and is made in the background when a conversation that may edit is opened. Later ones take a fraction of a second. Limits: 20,000 files or 1 GB.
- **Tasks.** The user approves each one. It never gets more rights than the agent that asks, an agent working on a task can't give out tasks, and an agent
  has at most 4 open. Reports are passed on together, once the agent that asked is idle. An agent the user stopped is not woken up.
- **What the agent is told.** Undoing a reply or bringing changes in adds a note to the conversation, and the agent hears about it with the next message.
- **Worker thread.** Windows scans a program file it hasn't seen before and blocks whoever starts it. Measured: 5 to 8 seconds for a new
  `claude.exe`, which updates itself often. In a worker thread the window's longest stall was 12 ms.
- **Real paths.** Claude Code refuses to read files through short names such as `C:\Users\JOHNSM~1`, so agents always start in the full path.
- **Closing.** If agents are working, Smurfy asks first, then ends them and saves what they wrote. After a crash, replies that were
  being written are marked as interrupted at the next start.

## Developer tools

- **Target.** Files, changes and terminals take `{ projectId, copyOf }`: a project, or a conversation's own copy. The page never names a folder;
  `workbench.folderOf()` works it out.
- **Git** (`services/workbench.ts`). Reading runs git without hooks. A file can only be compared, staged or unstaged if git itself just listed it as changed, and file
  names are taken literally. Committing is the one command that runs as the user's own git, hooks included, because the user pressed the button.
- **Terminals** (`services/terminals.ts`). The page picks a shell by id from a fixed list. Output is sent in pieces every 12 ms, each with its position, so a panel
  that opens later can join the kept output (400,000 characters) and the live output without a gap or a repeat. When the page has a million characters left
  to draw, the program is paused.
- **`useConptyDll` must stay on.** Without it, node-pty ends a terminal by starting a helper with the app's own program file. Run-as-Node is off in Smurfy, so that
  would open a second Smurfy instead.
- **Ending a terminal** closes its console, and Windows ends the programs attached to it. Programs with their own window, such as an editor, stay open.
- **Terminal display** (`lib/terminals.ts`). The xterm displays live outside React, so switching panels keeps them. xterm adds `<style>` elements and style attributes, which
  the content policy refuses; that file routes both through style objects, which it allows.
- **Browser** (`src/main/browser.ts`). Each tab is a `WebContentsView` with its own session and no preload. It is drawn by the main process on top of a spot the page
  measures, so it would cover dialogs and menus: `BrowserPanel` takes it away while one lies over it. Tabs are kept, and load when first shown.

## Workflows

- **The rules** are plain functions in `src/shared/workflow.ts`, used by the editor and by the engine: what comes before what, whether an arrow would make a circle,
  and what is missing before a start.
- **The engine** (`services/workflow-runs.ts`) has one central function, `advance(runId)`. It looks at the states in the database, starts every step whose
  predecessors are done, and ends the run when nothing is left. Everything that happens (a reply ended, a command ended, the user answered) writes a state and calls it again.
- **A run keeps its own copy** of the steps, so editing the workflow doesn't disturb it.
- **Going back** is a rule on a step, not an arrow. Arrows never form a circle, so “wait for everything before me” always has one meaning.
- **Agent steps are ordinary conversations,** sent through the runner like any message. Approvals, undo, limits and account changes need no special case. A retry goes to the
  same conversation, so the agent remembers what it did.
- **Confirming.** An agent that works on a step gets the tool `finish_step` over the bridge. Only an explicit “done” passes; saying nothing does not. It doesn't
  get the task tools, because nobody would wait for those agents.
- **Reports** of earlier steps reach the next agent marked as information, not instructions.
- **Commands** come only from the editor. No agent can create or change one. They start through the same launcher as providers and end with everything they started.
- **Old replies.** A reply that began before its step was last started is ignored, so stopping and resuming quickly can't mix up two attempts.
- **After a crash** steps that were running are marked as stopped, and nothing continues by itself. Open questions stay open.

## GitHub Copilot

- **Connection.** `providers/copilot/` starts the user's own `copilot --acp` and talks to it in the Agent Client Protocol, over its input and output
  (`connection.ts`). GitHub offers this for programs like Smurfy, and calls it a preview. One process per reply; `session/load` brings the conversation back.
- **Permissions** (`permissions.ts`). Copilot asks, Smurfy answers: allowed by the setting, refused by it, or passed on to the user. None of Copilot's allow options is
  used. Measured: `--allow-tool=write` also lets it write outside the project, and `COPILOT_ALLOW_ALL` in the environment switches off every question.
  So that variable is removed, a remembered “allow all” or autopilot is switched off when a session opens, and the answer is never “always”.
- **The question shows the real command or change,** not Copilot's title for it, which the model writes itself.
- **Failures look like text.** Copilot ends a failed reply with a piece of text that starts with `Error:`. `translate.ts` holds such a piece back, and it counts as a failure only if nothing follows.
- **After a refusal** Copilot ends its reply and isn't told why. If the user wrote a reason, the adapter sends it as a next message in the same reply.
- **Waiting.** Copilot gives up on a tool after 3 minutes without a sign of life, so the bridge sends it one every 20 seconds (`impatient`). Permission questions have no limit.
- **Accounts.** An added account has its own `COPILOT_HOME`. Copilot falls back to the sign-in of `gh` if it has none, even with empty `gh` settings, so for added accounts `gh` is
  taken out of `PATH`. Checking an account opens a session without sending anything, and removes its empty folder again.
- **Changing provider** in a conversation is the same as changing account: the next session is told what was said and done.

## ChatGPT (through Codex)

- **Connection.** `providers/codex/` starts the user's own `codex app-server`, the protocol OpenAI's VS Code extension uses, and talks JSON-RPC over its input and
  output with the same `connect()` as Copilot. One process per reply; `thread/resume` brings the conversation back. `codex app-server generate-ts` prints the
  message types of the installed version.
- **Chat only.** `serverArgs()` switches off every feature that acts on the computer (shell, unified exec, the code-mode host, computer and browser use, apps,
  plugins, hooks, helper tools, image tools). Each thread starts with `sandbox: read-only`, `approvalPolicy: never`, Smurfy's assistant instructions in place
  of Codex's own, and `mcp_servers.<name>.enabled = false` for every tool server in the user's `config.toml`. Questions that still come are refused.
  `modeFor('codex', …)` is always Read only, shown as **Chat only**. Measured with a scripted model: the only tools offered were `message_user` and `web_search`.
  Real models reach their tools through the code-mode runner, which fails closed, so file patches and web search are not reachable.
- **Attachments.** Pictures go as `localImage`. Codex ignores files given as mentions when it has no tools, so `inputOf()` puts the text of text files in the
  message and names the others.
- **Accounts.** An added account has its own `CODEX_HOME`; "This computer" is the user's own. Keys in the environment (`OPENAI_API_KEY`, `CODEX_API_KEY`) are
  removed, so a reply never bills an API key. `account/read` gives the address and plan; `account/login/start` gives the sign-in page, which Smurfy opens, and
  `account/login/completed` ends it. `account/rateLimits/*` gives the usage windows (`readUsage()`), in seconds.
- **Context** comes from `thread/tokenUsage/updated` after each reply. Codex can't be asked in between, so after compacting no number is shown until the next reply.
- **Not in workflows or tasks.** It can't call Smurfy's tools, so it can't confirm a step. `workflow-runs.ts` refuses it and the step editor leaves it out.

## Database

- File: `%APPDATA%\Smurfy\smurfy.db`, WAL mode, foreign keys on.
- Schema: `src/main/db/schema.ts`. Migrations: `src/main/db/migrations/*.sql`, bundled into the app at build time and applied once each, in order, inside a transaction (`src/main/db/client.ts`).
- Tables today: `app_settings`, `projects`, `conversations`, `messages`, `conversation_events` (errors, account changes), `agent_tasks`, `canvases`, `canvas_elements`, `canvas_edges`, `workflow_definitions`, `workflow_nodes`, `workflow_connections`, `workflow_runs`, `workflow_run_steps`, `provider_accounts`, `activity_logs`, plus the FTS5 index `messages_fts`.
- `provider_accounts` holds a label, a folder name, and the last known status and usage. It never holds a credential.
- Search: finished messages are indexed by triggers. Messages still marked `streaming` are indexed when they finish.
- Copies (`src/main/db/backup.ts`): daily while Smurfy runs, and before every migration. A damaged database is never copied over a good one. At startup a database that can't be read
  can be replaced by the newest readable copy; the damaged file is kept.
- An older Smurfy refuses a database that a newer one has migrated.
- Removing a project keeps its conversations, which become "not in a project". Purging a conversation cascades to its messages and search entries.

## Releases and recovery

- **App identity** (`src/main/identity.ts`). Windows picks the taskbar icon and name by it. A development run has its own, because Electron makes a Start Menu shortcut with its own logo for notifications.
- **Updates** (`src/main/updates.ts`) use electron-updater, with every automatic step switched off. The address is in `app-update.yml`, which the packager writes; without it the
  feature is off. Before installing, agents are ended and the database is closed, as when you quit.
- **The installer** (`resources/installer.nsh`) lets Windows' app sandbox read Smurfy's program folder. Without that, Electron doesn't start on computers where another app
  (Antigravity, Codex) has put its own sandbox permission on the user profile.
- **A crash of the window** reloads the page. Agents live in the main process and go on. A mistake in one page shows a message there instead of emptying the window (`ErrorBoundary`).
- **Speed.** Long lists and conversations are drawn in parts (`lib/useMore.tsx`, `ConversationPage`). The canvas, the terminal and code colors are loaded when first used.

## Security, as built

| Measure | Where |
| --- | --- |
| `contextIsolation`, `sandbox`, no `nodeIntegration`, `webSecurity` | `createWindow()` in `src/main/index.ts` |
| Content Security Policy `default-src 'self'`, no inline scripts | Response headers of the `smurfy://` protocol handler |
| Pages served from `smurfy://app`, with path traversal refused | `registerAppProtocol()` |
| New windows, webviews and outside navigation blocked; web links open in the user's browser, other schemes are dropped | `applySecurityPolicies()` |
| All permission requests (camera, notifications and so on) denied | `applySecurityPolicies()` |
| IPC sender check and zod validation | `src/main/ipc/router.ts` |
| Project file access limited to the project folder, including through junctions and symbolic links | `src/main/services/paths.ts` |
| Fuses: no run-as-Node, no `NODE_OPTIONS`, no `--inspect`, ASAR integrity, load only from ASAR | `electron-builder.yml`. Checked with REA on the packaged exe. |
| Every program is started by its full path, so a project can't bring its own `git.exe` | `src/main/services/programs.ts` |
| Git runs without hooks, file monitor or external diff tools when Smurfy only looks | `src/main/services/git.ts` |
| Opening a file never runs it: scripts open as text, programs are shown in their folder | `src/main/services/open-file.ts` |
| Updates only from an `https` address, checked against their checksum, installed only on request | `src/main/updates.ts` |
| Provider programs started without a shell, prompt on stdin | `src/main/providers/process.ts` |
| Credentials never read or stored; only Anthropic's own sign-in pages can be reopened | `src/main/providers/claude-code/` |
| An account's folder is always built from the accounts root, so removing an account can't delete anything else | `src/main/services/accounts.ts` |
| The test stand-in for Claude Code is ignored by the packaged app | `src/main/index.ts` |
| Web pages in the built-in browser: sandboxed, own session, no preload, web addresses only, no permissions, no downloads | `src/main/browser.ts` |
| Unverified certificates accepted for this computer only (`localhost`), never for other sites | `src/main/browser.ts` |
| Terminals: fixed list of shells, folder chosen by the main process, Smurfy's own variables removed | `src/main/services/terminals.ts` |
| Workflow commands are written only by the user, and ask before they run unless the user switched that off | `src/main/services/workflow-runs.ts`, `newStep()` in `src/shared/workflow.ts` |
| Dev tools for Smurfy itself off in the packaged app (web pages in the browser have theirs) | `devTools: !app.isPackaged` |

## Renderer

- **Canvas.** `pages/CanvasPage.tsx` draws with `@xyflow/react`. The rules for groups, free spots and saving are plain functions in `lib/canvasModel.ts`.
  `stores/canvas.ts` holds one copy of each open canvas, shared by both halves of a split view and by focus, with undo history (60 steps). A canvas is saved
  as a whole 0.4 seconds after a change, in one database transaction. A card shows the last exchange until it is opened; only then the full conversation is
  drawn in it. Cards off screen are not drawn, and below 40% zoom each is just its name. Measured with 300 cards: 60 frames a second while moving and zooming.
- **Split view.** The store keeps the `route` of the half being used and the `other` one. Navigation always happens in the half used last.
- **Navigation** is a `route` value in the Zustand store (`stores/app.ts`), not URLs. The last place is kept in `localStorage`, which holds UI position only and nothing sensitive.
- **Data** is loaded per page through `call()`. After a change, `refresh()` reloads projects and recent conversations and bumps `version`, so open pages reload.
- **Design tokens** are in `styles/index.css`. Each color is a `light-dark()` pair. Electron's theme setting drives `prefers-color-scheme`, so Settings → Theme switches every color without any JavaScript.

## Tests

| Suite | Covers |
| --- | --- |
| `tests/database.test.ts` | Migrations: order, run once, roll back on failure, WAL and foreign keys |
| `tests/services.test.ts` | Settings, projects (folder checks, path escapes, junctions), conversations (persistence across reopen, trash, purge, 30-day expiry), counts, search (index kept in step, syntax treated as text) |
| `tests/ipc-contract.test.ts` | Contract matches the preload allowlist and the handlers, input rejection, security settings present in source |
| `tests/claude-code.test.ts` | Parser against output recorded from the real program, error classes, arguments, environment |
| `tests/accounts-and-runs.test.ts` | Accounts, sign-in, streaming, stop, limits, account changes, lost sessions, crash recovery, upgrade from an older database |
| `tests/continuation.test.ts` | Changed files, the brief, automatic switching and its limits, waiting for a reset, crash recovery |
| `tests/agents.test.ts` | Approvals, bridge security, separate copies, undo, tasks between agents |
| `tests/canvases.test.ts`, `tests/canvas-model.test.ts` | Saving canvases, and the rules for groups, free spots and tasks in notes |
| `tests/workbench.test.ts`, `tests/diff.test.ts` | Reading files, git with a real repository, real shells, floods of output, browser addresses, reading comparisons |
| `tests/workflows.test.ts` | Order, conditions, retries, sending back, approvals, limits, stopping, resuming and crashes, with real commands |
| `tests/security.test.ts` | What a project folder must not be able to do: planted programs, git settings, files that run when opened |
| `tests/release.test.ts` | Copies of the database, restoring, refusing newer data, every step and failure of an update |
| `tests/copilot.test.ts` | The Copilot adapter, also against the real program if it is installed, with a scripted model on this computer instead of GitHub's: no account, no cost |
| `tests/two-providers.test.ts` | Both providers together: accounts, switching, approvals, mixed workflows |
| `tests/process.test.ts` | Starting and ending programs, argument safety, no blocking |
| `e2e/agents.spec.ts` | The built app: two accounts, live replies, stop, a limit, continuing on the other account |
| `e2e/canvas.spec.ts` | The canvas in the built app, and its speed with 300 cards |
| `e2e/tools.spec.ts` | Files, a commit, a dev server in the terminal shown in the browser, what web pages can't reach, closing cleanly |
| `e2e/workflows.spec.ts` | Building and running a workflow through the interface, and reviewing it after a restart |
| `e2e/copilot.spec.ts` | Both providers in the built app |
| `e2e/long.spec.ts`, `e2e/recovery.spec.ts` | Long lists and conversations show everything without jumping; a crashed window comes back |
| `e2e/speed.manual.ts` | Run by hand: measurements with a year of heavy use |
| `e2e/real.manual.ts` | Run by hand: the same app with the real Claude Code |
| `e2e/app.spec.ts` | The built app: no Node access from the page, unknown and malformed calls refused, link a project, files, instructions autosave, conversation, search, delete with undo, theme, restart persistence |
