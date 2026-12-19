# Smurfy

A local-first desktop workspace for running AI coding agents across your projects. Smurfy keeps your projects,
conversations and settings in a database on your own computer.

**Status: Claude Code and GitHub Copilot work, with several agents, an infinite canvas, workflows, and a built-in terminal, browser and git view. ChatGPT works for just asking.** You can link project folders, talk to Claude Code in them with live replies, use several
Claude accounts side by side, ask ChatGPT anything with your ChatGPT account, and keep every conversation saved and searchable. Ollama and OpenRouter
are not connected yet.

**New here? Read [How to use Smurfy](docs/HOW_TO_USE.md).** The same guide is in the app, under **How to use**.

See [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md).

## Requirements

- Windows 10 or 11 (64-bit)
- Node.js 22.18 or later (developed with 24.20)
- [Claude Code](https://code.claude.com/docs/en/setup) 2.1.259 or later, signed in to a plan. Smurfy uses the one already on your computer.
- [GitHub Copilot CLI](https://docs.github.com/copilot/how-tos/copilot-cli) 1.0.83 or later, optional, with a plan that includes Copilot
- [Codex](https://help.openai.com/en/articles/11369540-using-codex-cli) 0.179.0 or later (`npm install -g @openai/codex`), optional, for ChatGPT. Any ChatGPT plan, Free included
- Git, optional, for seeing and committing changes, and for separate copies

To use Smurfy, run `release\Smurfy-Setup.exe` (always the newest build; `release\win-unpacked\Smurfy.exe` is the same version without installing). It installs for your Windows account only and needs no administrator. Windows warns about it, because
it is not signed yet: choose **More info**, then **Run anyway**. The rest of this section is for developing it.

No C++ compiler is needed: the SQLite driver and the terminal module ship prebuilt binaries.

## Install and run

```powershell
npm install
```

```powershell
npm run dev
```

`npm install` does not download the Electron runtime itself. If `npm run dev` says Electron is missing, run:

```powershell
node node_modules/electron/install.js
```

## Using Claude accounts

Open **Accounts** in the sidebar.

- **This computer** is the sign-in Claude Code already uses in your own terminal. Smurfy shows it but never changes it.
- **Add account** opens Claude's sign-in page in your browser. If it signs you straight in to the account you already have,
  sign out of claude.ai in the browser first. If the page shows a code to paste, choose **Use a terminal window**.
- New conversations use the default account. Pick another one below the message box. The conversation comes along: the other
  account can't open the first one's session, so Smurfy sends it the earlier messages once.
- When an account reaches its plan limit, you can continue on another account or have the conversation continue by itself when the limit
  resets (Smurfy has to be open, or it continues when you next open it). The next session is told what was asked, what is already done,
  what may be half done, and which files changed. Open **What is handed over** in the conversation to read it.
- Automatic switching is off. To turn it on, include two or more accounts under Accounts. Only include accounts you are entitled to use separately.
- Smurfy never sees or stores a password or token. Each added account is a folder that Claude Code itself signs in to.

## Using GitHub Copilot

If the Copilot CLI is installed, it appears in **Accounts** by itself. **This computer** is whatever `copilot` uses in your own terminal. That can be the sign-in of
GitHub's other tool, `gh`, if you never signed in to Copilot itself.

- **Choose it** under the message box, beside the Claude accounts, or make it the one for new conversations in Settings. You can change in the middle of a conversation.
- **In workflows,** every step has its own choice of account and model.
- **The list of models** comes from Copilot itself. Which ones you may use depends on your plan. Copilot Free and Student
  only have its automatic choice. Copilot then ignores the model you picked without a word, so Smurfy tells you, and shows the model that really answered.
- **Permissions** are the same as for Claude, except Auto: Copilot has no safety check to rely on. Smurfy decides or asks you; Copilot's own “allow everything” settings have no effect here.
  If you refuse something, Copilot ends its reply. Write a reason, and it goes on with that in mind.
- **It starts slowly if you gave Copilot MCP servers of your own,** because it loads them for every reply, as in your terminal. `copilot mcp list` shows them.
- **Adding a second account** opens GitHub's sign-in page. GitHub allows one free account per person. In an added account, agents don't find the `gh` program,
  because it would give them your other sign-in.
- Copilot doesn't say how much of your plan is left, so Smurfy can't show it. See github.com, Settings, Copilot.

## Using ChatGPT

Smurfy talks with ChatGPT through **Codex**, OpenAI's own program, signed in with your ChatGPT account. OpenAI includes Codex in every ChatGPT plan, Free
included ([OpenAI help](https://help.openai.com/en/articles/11369540-using-codex-cli)). If Codex is installed, ChatGPT appears in **Accounts** by itself.
**This computer** is the sign-in your own Codex and OpenAI's VS Code extension use.

- **Just ask:** **Ask ChatGPT** on the home page starts a conversation outside any project. You can also choose a ChatGPT account under any message box.
- **Chat only.** ChatGPT has no tools here that act on your computer: running commands, code, the browser, apps, plugins and hooks are switched off, it
  answers to the instructions of a general assistant instead of Codex's coding ones, and it works read-only with nothing to approve. Your own Codex tool
  servers (MCP) are switched off for Smurfy's conversations. It can't do workflow steps or hand out tasks.
- **Photos and files:** pictures go along as pictures. The text of a text file goes into the message, up to 256 KB a file. Other kinds of files, such as PDF
  or Word, can't be read yet; ChatGPT is told their names.
- **Models and effort** come from Codex. Your plan decides which models there are: on Free they are GPT-6-Luna and GPT-5.6-Luna.
- **Usage:** Smurfy shows how much of your plan's Codex allowance is used, and waits for it to reset like with Claude. It counts against Codex's limits, not
  against chats on chatgpt.com, and these conversations don't show up in your chatgpt.com history. They do show up in your own Codex's list.
- **Not yet:** web search (Codex keeps it inside a code runner, which Smurfy leaves off), making pictures, voice, and ChatGPT's memory of you.
- **Adding a second account** opens OpenAI's sign-in page in your browser. Signing out of **This computer** is done in your own Codex, with `codex logout`.

## The message box

What an agent may do is set per conversation, below the message box:

| Setting | What the agent can do |
| --- | --- |
| Read only (default) | Read files and search the web. It has no tools that change anything. |
| Ask first | Asks you before every change, and before every command that could do something. |
| Edit files | Changes files in the project folder and runs harmless commands by itself. Asks you before anything else. |
| Auto (Claude only) | Approves by itself. Claude Code's own safety check looks at each action and refuses the risky ones. Use it for work you can undo. |

Your own Claude Code permission rules apply to Claude too: what they allow is not asked about. If Smurfy isn't in front when an agent needs you,
Windows shows a notification.

- **Photos and files:** the **+** button, Ctrl U, dropping them on the conversation, or pasting a screenshot. Up to 20 a message and 50 MB each. Smurfy keeps its own
  copy until the conversation is deleted for good. The AI looks at pictures directly and reads other files if it can.
- **Folders:** a project can have up to 10 more folders beside its main one. Agents may use them within the permission above. Files, Changes, Undo and separate copies
  cover the main folder only; an agent in a separate copy can only read the others.
- **Model and effort:** the lists come from Claude Code and Copilot themselves. More effort is slower and uses more of your plan.
- **Context:** the ring shows how full the model's memory is. Click it to see what fills it. **Compact now** replaces the earlier conversation in that memory with a summary.

## Several agents

- Every conversation is an agent. **Agents** in the sidebar shows what each one is doing and which ones need an answer.
- Two conversations can't change the same folder at once. To let them, choose **Work in its own copy** in a conversation's menu (the project must be a git
  repository with a commit). It starts from your folder as it is now, uncommitted changes included. Ignored files such as `node_modules` and `.env` are not copied.
- **Bring in changes** puts the copy's changes into your project as ordinary uncommitted changes, beside your own. If one doesn't fit, nothing is changed.
- Ask an agent to split work up, and it can start other agents. You approve each task first. Their reports go back to the agent that asked.
- **Undo** under a reply puts every file back as it was before it, for 14 days, with or without git. Files that `.gitignore` excludes are not covered.

## Canvases

Make a canvas in the sidebar, then lay out conversations, projects and notes on it. A canvas only shows conversations and projects: removing a card, or the
whole canvas, never deletes them. Notes and groups live on their canvas.

- **Add:** double-click for a new conversation, right-click for everything else, or drag a conversation or project in from the sidebar.
- **Use:** click into a card to work in it. Click outside to close it again.
- **Move around:** scroll, Space and drag, or drag with the middle button. Ctrl and scroll zooms.
- **Select:** drag over empty space, or Shift-click. Then **Focus** (F) fills the window with those cards, and **Group** (Ctrl G) puts a frame around them.
- **Connect:** drag from the dot on a card's edge to another card. Double-click an arrow to name it. Tasks between agents draw their own arrows.
- **Notes** are Markdown. A line that starts with `- [ ]` is a task you can tick.
- **Split view** (Ctrl \\) shows any two pages side by side. Ctrl-click in the sidebar opens a page in the other half.

## Workflows

A workflow is a list of steps that run by themselves, in order. Open **Workflows** in the sidebar and start with “Build a feature”, or with an empty one.

- **Draw it:** choose a step and **Add step** to put a new one after it. Drag from the dot below a step to another step to connect them. Steps that don't wait for
  each other run at the same time, except that only one at a time may change files.
- **Fill in a step:** click it. Say what it does, when it counts as done, and what happens if it isn't. The next step starts only when it is really done.
- **Start it:** click an empty spot or **Run**, write what you want, and choose **Start the workflow**. Smurfy first lists what it will start, and every command that
  runs without asking.
- **While it runs:** the same picture shows how far it is. Click a step to read its report or open its conversation. The number beside Workflows in the sidebar means a step waits for you.
- **If it stops:** read why, fix it or change your mind, and choose **Resume from there**. To change the steps themselves, edit the workflow and start a new run:
  a run always uses the steps it started with.

Each agent step is a full Claude conversation and uses your plan. A run never starts more than 60 agents and commands, retries included.

## Files, changes, terminal and browser

They are in the side panel, for the project or conversation you are in. The button at the top right of the panel opens one in the other half of the window,
for example your site beside the conversation that is building it.

- **Files:** click a file to read it. **Edit** opens it in your editor.
- **Changes:** what changed since the last commit. The plus stages a file, the minus unstages it. Commit uses your own git name, hooks and signing. Smurfy never pushes.
- **Terminal:** starts in the project's folder. The small arrow offers the other shells on your computer. Ctrl-click a `localhost` address to open it in Smurfy's
  browser; other addresses open in your own. Terminals end when you close Smurfy.
- **Browser:** type an address, or just a port: `3000` opens `localhost:3000`. It shares nothing with your own browser, and web pages in it can't reach Smurfy or
  your files. Downloads, camera, microphone and notifications are refused.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts Smurfy with hot reload |
| `npm run build` | Builds main, preload and renderer into `out/` |
| `npm start` | Runs the built app from `out/` |
| `npm run typecheck` | Type-checks the main process, renderer and end-to-end tests |
| `npm test` | Unit and integration tests (Vitest) |
| `npm run test:e2e` | Builds, then drives the real app with Playwright. Uses a stand-in for Claude Code, so it costs nothing. |
| `npm run practice` | Opens a separate practice copy with a pretend Claude. Send `[limit]` to see what happens at a plan limit. |
| `npx playwright test --config playwright.real.config.ts` | The same app with your **real** Claude Code. Uses a little of your plan, so run it only on purpose. |
| `npm run db:generate` | Creates a migration after you change `src/main/db/schema.ts` |
| `npm run pack` | Packages into `release/win-unpacked/` (no installer) |
| `npm run dist` | Builds the Windows installer into `release/`, without the checks of `npm run release` |
| `npm run release` | Tests, builds and checks a release, then replaces `release\Smurfy-Setup.exe` and `release\win-unpacked`. See [docs/RELEASING.md](docs/RELEASING.md). |
| `npm run ship` | Tags the committed version and pushes it. GitHub Actions then builds and publishes the release that installed copies update from |
| `npm run publish:github` | Publishes what is in `release\` on GitHub from this computer, without GitHub Actions |
| `npm run notices` | Collects the licenses of everything that ships in Smurfy |
| `npx playwright test --config playwright.speed.config.ts` | Measures speed with 2,000 conversations and 100,000 messages |

## Where your data lives

Everything is stored in `%APPDATA%\Smurfy`:

| Path | Contents |
| --- | --- |
| `smurfy.db` | SQLite database: projects, conversations, messages, settings, activity |
| `accounts\claude-code\<id>` | One folder per added Claude account. Claude Code keeps that account's sign-in here. |
| `copies\<id>` | Separate copies of projects (git worktrees) |
| `undo` | File snapshots for Undo, kept 14 days |
| `scratch\<id>` | Working folder of a conversation that isn't in a project |
| `backups` | Copies of the database: one a day (the last 5), and one before each upgrade (the last 2) |
| `logs\main.log` | Main-process log: startup, load errors, blocked requests |

Settings → Your data shows these paths and opens the folder. Deleted conversations stay in Trash for 30 days.

**Going back to a copy.** If the database is damaged, Smurfy offers the newest copy by itself when it starts. To do it by hand, close Smurfy, rename `smurfy.db`, delete
`smurfy.db-wal` and `smurfy.db-shm` if they are there, and copy a file from `backups` to `smurfy.db`. The copies don't contain your project files or sign-ins.

Removing Smurfy in Windows keeps this folder. Delete it yourself if you want everything gone.

To run Smurfy against a separate data folder (for testing), set `SMURFY_USER_DATA`:

```powershell
$env:SMURFY_USER_DATA = "$env:TEMP\smurfy-test"; npm start
```

## Updates and safety

- **Updates** are in Settings, if your copy was built with an update address. Smurfy tells you about a new version; you decide when to download and install it.
- **Only link folders you trust.** Smurfy itself starts nothing from a project just by opening it. But when an agent works there, Claude Code follows the project's own
  settings, and those can run programs.
- With “Windows' default app” as your editor, scripts open as text and programs are shown in their folder. Smurfy never runs them.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Ctrl K | Search conversations, message text and projects, or run a command |
| Ctrl N | New conversation, in the current project |
| Ctrl , | Settings |
| Ctrl Shift B | Show or hide the side panel |
| Ctrl Shift E, G, T, L | Show files, git changes, the terminal, the browser |
| Ctrl C, Ctrl V | Copy the selection, paste, in a terminal. Without a selection, Ctrl C stops the program. |
| Ctrl \\ | Split view |
| Alt ← | Back |
| Ctrl Z, Ctrl Y | Undo and redo, on a canvas |
| Delete | Remove the selected cards from a canvas |
| Ctrl A, Ctrl G, F | Select all, group, focus, on a canvas |
| Ctrl 0 | Zoom to 100%, on a canvas |
| Enter / Shift Enter | Send / new line, in the message box |
| ↑ | Recall your last message, in an empty message box |

## Logo and icons

The logo source is `resources/brand/smurfy-logo-source.png`. After replacing it, regenerate the icons:

```powershell
npx electron scripts/brand-assets.cjs
```

## Documents

- [ARCHITECTURE.md](ARCHITECTURE.md): how the app is built today
- [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md): what is done, what is next, test results
- [docs/RELEASING.md](docs/RELEASING.md): making, signing and updating releases
- [docs/REFERENCE_ANALYSIS.md](docs/REFERENCE_ANALYSIS.md): what Morphy does, and how it was studied
- [docs/FEATURE_MATRIX.md](docs/FEATURE_MATRIX.md): every feature, its priority and status
- [docs/Smurfy_ARCHITECTURE.md](docs/Smurfy_ARCHITECTURE.md): the target design, database, provider and multi-account strategy
- [docs/DEVELOPMENT_ROADMAP.md](docs/DEVELOPMENT_ROADMAP.md): the nine phases
