# Feature matrix

Everything in "Observed behavior" comes from Morphy's public docs. Where the docs do not say, the cell says so.

- **Priority**: P1 needed for the app to be useful, P2 important, P3 later.
- **Status** describes Smurfy: Done, Partial, Planned, Not planned. See [DEVELOPMENT_STATUS.md](../DEVELOPMENT_STATUS.md) for test evidence.

## Confirmed features

| Feature | Description | Observed behavior (Morphy) | Expected user interaction | Proposed Smurfy implementation | Priority | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Projects | Link work to a code folder | A vault folder linked to a working folder. Chats inside it work there. | New project, pick a folder | `projects` table, native folder picker, path checked in the main process | P1 | Done (Phase 2) |
| Project instructions | Standing guidance for agents | Per chat and for all chats | Type in a box, saved automatically | `projects.instructions`, sent with each agent run | P1 | Done (Phase 2) |
| Open in editor | Jump to VS Code and others | Click a chat's folder, choose an editor | Button on the project | `vscode://` and `cursor://` links, or the system file manager | P2 | Done (Phase 2) |
| Conversations | Independent, saved chats | Each chat is a file | New conversation, type, reopen later | `conversations` and `messages` tables | P1 | Done (Phase 2) |
| Rename, delete, restore | Manage history | Trash keeps items for 3 days | Menu on each row, Undo after delete | Soft delete, removed for good after 30 days | P1 | Done (Phase 2) |
| Search | Find a conversation | Ctrl+K finds folders, canvases, chats, cards | Ctrl+K, type, Enter | SQLite FTS5 over titles and messages | P1 | Done (Phase 2) |
| Light and dark | Appearance | Dark, Light or System | Setting | Design tokens, follows Windows by default | P2 | Done (Phase 1) |
| Provider status | Which AIs are ready | Not installed, not connected, connected, can't start, couldn't check | Settings, Accounts | Provider adapter `detect()` and `accountStatus()` | P1 | Done (Phase 3) |
| Claude Code | Run Claude agents | Bundled, uses Claude Code's own sign-in | Pick in the chat | Runs the user's own unmodified `claude` program | P1 | Done (Phase 3) |
| Codex | Run OpenAI agents | Uses the Codex CLI | Pick in the chat | Adapter on Codex's app server, with a ChatGPT sign-in | P1 | Chat only, as ChatGPT (0.13). Project work not started |
| GitHub Copilot | A second agent | Uses its own CLI | Pick in the chat | Adapter over the Agent Client Protocol | P2 | Done |
| Antigravity, OpenCode | More agents | Uses each tool's own CLI | Pick in the chat | One adapter each | P2 | Planned |
| Ollama, OpenRouter | Local and hosted models | Run through the Codex CLI | Add in Settings | Direct HTTP adapters. Chat only, no file editing at first. | P2 | Planned (Phase 3) |
| Several accounts per provider | Keep two or more sign-ins | Claude, Codex, Grok, OpenCode | Add another account, Switch | Separate config folder per account | P1 | Done for Claude Code (Phase 3) |
| Account per conversation | Pin a chat to an account | In the chat's model menu | Choose in the composer | `conversations.account_id` | P1 | Done (Phase 3) |
| Switch at a limit | Continue on another account | Asks by default, automatic optional | Click Switch, or turn on automatic | Limit classifier, handover summary, switch record | P1 | Done (Phase 4) |
| Change AI mid-chat | Carry context to another AI | Newest 24 messages go with the next message | Pick another provider | Same handover mechanism as an account switch | P2 | Done (0.10) |
| Usage display | Plan usage and reset time | Session and week percentages | Corner badge, Settings | Only where a provider documents it | P2 | Done for Claude Code (Phase 3) |
| Permission modes | What an agent may do | Five modes per chat | Pick in the chat | Read only and Edit files first. Ask each time comes with Phase 5. | P1 | Done (Phase 5) |
| Several agents at once | Parallel work | Each chat is an agent | Start more conversations | Process manager in the main process | P1 | Done (Phase 5) |
| Separate copies | Git worktree per agent | Branch per chat, bring changes in | Toggle on the agent | `git worktree`, merge needs approval | P1 | Done (Phase 5) |
| Undo a turn | Restore files | Works without git | Undo under a reply | Snapshot before each run | P2 | Done (Phase 5) |
| Agent to agent messages | Pass results on | Flows, and the built-in assistant | Assign a task | `agent_tasks`, `agent_messages` | P1 | Done (Phase 5) |
| Infinite canvas | Arrange work spatially | Pan, zoom 15% to 250%, minimap | Drag, scroll, pinch | `@xyflow/react`, positions in SQLite | P1 | Done (Phase 6) |
| Several canvases | One per topic | Each is a file and a tab | New canvas | `canvases`, `canvas_elements` | P1 | Done (Phase 6) |
| Groups | Named frames | Ctrl+G, can link to a folder | Select, group | xyflow parent nodes | P2 | Done (Phase 6) |
| Notes | Markdown notes | Live formatting, tasks, tables | New note | Markdown note element | P2 | Done (Phase 6) |
| Focus mode | Tile selected chats | Saved as a view with a tab | Select, Focus | Tiled view over selected elements | P2 | Done (Phase 6) |
| Split view | Two canvases side by side | Drag a tab to the right | Drag or button | Resizable panes | P2 | Done (Phase 6) |
| Web page cards | Live page on the canvas | Pro feature | Right-click, enter address | `WebContentsView` with a separate session | P3 | Planned (Phase 7) |
| Live data cards | Small apps built by the agent | HTML cards that keep data | Ask the assistant | Sandboxed frame. Needs its own security review. | P3 | Planned (Phase 7) |
| Terminal | Shell per project | Keeps running when hidden | Dock tab | `xterm.js` and `node-pty` | P1 | Done (Phase 7) |
| Browser | Preview localhost | Tabs in the dock | Dock tab | `WebContentsView`, isolated session | P1 | Done (Phase 7) |
| File viewer | Read project files | Dock tab, shows changes per turn | Click a file | File list and viewer, edit in your editor | P2 | Done (Phase 7) |
| Git status | Branch and changes | Shown on the chat's start screen | Automatic | Comparison, stage, commit. No push or discard. | P2 | Done (Phase 7) |
| Flows | Visual automation | Arrows with rules between steps | Draw arrows, Start | Workflow engine with completion conditions | P2 | Done (Phase 8) |
| Auto update | New versions install on quit | Downloads by itself | None | `electron-updater`, needs a release host and a signing certificate | P2 | Planned (Phase 9) |

## Confirmed in Morphy, not planned for Smurfy

| Feature | Reason |
| --- | --- |
| Leaderboard, mascot styles, skins, wallpapers | Decoration, not in the brief |
| Plugin marketplace | Large security surface, not in the brief |
| Phone remote control, voice typing | Not in the brief |
| "No guardrails" mode | The brief requires approval for consequential actions |

## In the brief, not confirmed in Morphy

| Feature | Note |
| --- | --- |
| Generated handover summary at an account switch | Morphy's docs describe carrying messages along, not a summary of unfinished work |
| Guard against repeating work already done | Not described |
| Error history per conversation | Not described |
