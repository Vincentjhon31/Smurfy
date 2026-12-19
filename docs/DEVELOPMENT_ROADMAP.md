# Development roadmap

Each phase ends with a runnable app, passing tests, and an updated [DEVELOPMENT_STATUS.md](../DEVELOPMENT_STATUS.md).
A phase is done only when its "Done when" line has been checked in the running app.

| Phase | What it adds | Done when |
| --- | --- | --- |
| 0. Analysis and planning | The four documents in this folder | Written and reviewed |
| 1. Foundation | Secure Electron shell, SQLite with migrations, interface, navigation, themes, settings | App starts, renderer has no Node access, settings survive a restart |
| 2. Projects and conversations | Link folders, conversations, messages, search, trash, activity | Conversations are intact after closing and reopening the app |
| 3. Providers and accounts | Adapter contract, Claude Code, then Codex, then the others. Several accounts per provider. | A real answer streams from each provider marked as working |
| 4. Continuation | Limit detection, handover summary, manual then automatic switching, recovery after a crash | An interrupted task continues on a second account without repeating finished work |
| 5. Several agents | Process manager, states, git worktrees, tasks and messages between agents, per-action approval | Two agents edit one repository without overwriting each other |
| 6. Canvas | xyflow canvas, notes, groups, arrows, focus, split view | 200 elements pan and zoom smoothly |
| 7. Developer tools | Terminal, browser, file viewer, git changes | Dev server started in the terminal shows in the browser panel |
| 8. Workflows | Visual steps, completion conditions, retries, approvals | A five-step workflow stops at a failed condition |
| 9. Release | Installer, signing, updates, security and performance review | Clean install and update on Windows 10 and 11 |

## Order inside Phase 3

1. **Claude Code**: installed on this computer, best documented for this use.
2. **GitHub Copilot CLI**: done.
3. **Codex**: needs `npm install -g @openai/codex` and a ChatGPT sign-in.
4. **Ollama**: plain local HTTP, no account.
5. **OpenRouter**: HTTP with an API key, the first use of encrypted key storage.
6. **OpenCode** and **Antigravity**.

## Risks

| Risk | Effect | Plan |
| --- | --- | --- |
| Providers change their command-line output | An adapter breaks | Adapters are isolated, the parser ignores unknown events, versions are recorded |
| Provider terms restrict third-party apps | A feature has to change | See the multi-account section of the [architecture](Smurfy_ARCHITECTURE.md#6-multi-account-strategy) |
| `node-pty` is native code | Packaging problems | Add it only in Phase 7, test the installer at once |
| An unsigned installer | Windows SmartScreen warns users | Buy a code signing certificate before sharing the app. See [RELEASING.md](RELEASING.md). |
