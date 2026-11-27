# Duet: WhatsApp for your AI agents

Duet is a desktop app that runs WhatsApp Web for your numbers and gives AI agents such as Claude Code and Codex a **local** MCP connection to them. Duet starts with one account. Use **+ Add account** in the sidebar to link up to four, and use Split to see two side by side. Agents can read and search chats, prepare replies for you to approve, send when you say so, and **babysit a conversation** by waiting for the other person to answer. The right drawer shows drafts, watched chats and agent activity.

Nothing goes through a server: the app, the MCP bridge and all state stay on your machine. Each number has an access switch that agents cannot turn on themselves.

**Install:** give your agent this link and let it do the rest: <https://whatsapp.gvridi.com/install.md>. Or follow the same steps yourself: clone, `npm ci`, `npm test`, `npm run package`, start the app from `release/`, scan the QR code, add the MCP server (account menu → Copy MCP config), and copy [`skill/duet`](skill/duet) into your agent's skills folder.

> **Read this first.** Duet automates WhatsApp Web, which WhatsApp does not officially support for automation. It is built for one person's own chats at human pace. Bulk or unsolicited messaging can get a number banned. Independent software, not affiliated with WhatsApp or Meta. MIT licensed, no warranty.

## WhatsApp Duet 0.3.1 in detail

A Windows and macOS Electron workspace with independent WhatsApp sessions and a local MCP interface for agent work. Independent software, not affiliated with WhatsApp or Meta. For the Apple Silicon source handoff, start with [MAC_SETUP.md](MAC_SETUP.md). macOS support has source-level checks but still requires a native Mac build and live verification.

## Workspace and sessions

On Windows, open `release/WhatsApp-Duet-win32-x64/WhatsApp-Duet.exe` and keep its release folder together. On macOS, build locally and install `WhatsApp-Duet.app` following MAC_SETUP.md. Each account uses its own persistent partition; closing, restarting or rebuilding the app preserves linked sessions. Windows portable profiles and workflow state live in `release/.duet-data`; Mac data lives in `~/Library/Application Support/WhatsApp Duet`. Both are outside the application replaced by updates. Do not distribute either data folder.

The left sidebar holds account settings, persistent MCP switches, reload, rename, layout and connection status. It collapses from 216 to 64 pixels, retaining account initials, layout controls, prepared-reply counts and settings. The center has no Duet header/footer. The right drawer contains only agent-prepared replies, with Send, Copy and Dismiss. Manual Send displays the exact account, stable chat ID and text before submission; it remains available when agent access is off.

## Agent access

Each account's **MCP access** switch is a persistent full-access kill switch. On permits supported operations across that account without per-chat grants or repeated Duet prompts. Off rejects agent reads, screenshots, navigation, drafts, writes and workflow access. Agents cannot toggle it. An action already dispatched cannot be undone by switching access off. Account labels and enabled states remain discoverable.

Full access is capability, not an instruction to send. Agents must follow the user's task, standing rules and host permission policies. A read request stays read-only. Explicitly authorized sends and follow-ups can proceed without a second Duet approval. All agents share account authority; there are no individual-agent permission profiles.

The original Windows installation registers the global `duet` stdio MCP in Codex and Claude Code using a shared skill/helper. New installations can use the sidebar's **Copy MCP config**; macOS setup generates its own installed-path configuration. The server includes the account and privacy instructions itself. A new agent chat or MCP reconnect may be needed to load newly registered tools.

The shared Node helper launches Duet in the background when needed. No Windows startup entry is installed. The `open` command brings its window forward. When all account switches are off, normal agent calls leave the app closed and refuse account operations.

```sh
npm run mcp
```

Configure `DUET_DISCOVERY` and, for background autolaunch of an installed build, `DUET_APP` using that installation's MCP configuration. Do not copy another person's installation manifest. Request example: `{ "account": "a", "query": "contact name" }`. Put arguments in structured tool calls, JSON files or stdin; never interpolate message text into shell commands.

## Tools and durable work

The MCP publishes global behavioral instructions and 39 typed tools:

| Purpose | Tools |
|---|---|
| Discovery | `list_accounts`, `account_status`, `list_chats`, `search_chats`, `resolve_contact`, `list_contacts`, `save_contact` |
| Conversations | `get_messages`, `search_messages`, `read_current_chat`, `screenshot`, `open_chat`, `chat_info`, `message_status`, `group_info` |
| Replies and media | `prepare_draft`, `list_drafts`, `send_draft`, `send_text`, `send_file`, `download_media` |
| Other actions | `react_message`, `edit_message`, `delete_message`, `forward_message`, `chat_action`, `group_action` |
| Reply watches (babysitting) | `watch_replies`, `wait_watch`, `list_watches`, `end_watch`, `cancel_watch` |
| Durable state | `get_operation`, `get_events`, `wait_events`, `changed_chats`, `create_task`, `list_tasks`, `update_task` |

Chats and recipients use stable IDs, including WhatsApp LIDs, rather than ambiguous display names. API reads reach the synced index/history without changing the selected conversation. `open_chat` may mark messages read. `get_messages` paginates by message ID. Search uses WhatsApp's index when available or a bounded history scan with `nextCursor` and coverage. Continue pagination before claiming a global no-match.

Event cursors are global and only grow. Every `get_events`/`wait_events` response has `latestCursor`; `after: "latest"` gives the current position without paging, and a cursor beyond the latest is rejected. `changed_chats` answers "did anyone in these chats reply since the cursor?" for a task checkpoint or a list of chats in one call: it combines the event log with a per-chat check of WhatsApp's chat index, so a quiet chat or a Duet restart cannot hide a reply. `save_contact` creates or renames a contact through WhatsApp Web's own save-contact action (with the "Sync contact to phone" option); `dryRun` only reads.

Babysitting a chat: after messaging someone, an agent calls `watch_replies` with a one-line `goal`, its `owner` (app, session name, session ID) and how long to watch. Duet checks the chat itself, waits until the person stops writing (about 45 seconds of quiet) and then wakes the waiting agent (`duet.mjs wait-watch`) with all their new messages, or starts a new agent if none is waiting. Each batch carries a round number and is returned again on a retry until the agent acknowledges it, so a lost response never skips a reply; waiting again with `ack` = that round keeps the same watch going for the next reply, and `end_watch` closes it with a one-line outcome. Expiry runs even while WhatsApp is disconnected or an account is switched off, and long waits do not queue behind WhatsApp reads and writes. There is one watcher per chat, so two agents never answer the same person. The right-hand **Agent activity** drawer shows, per account: what needs you (drafts to send, replies nobody is handling, actions that may not have gone through), what is being watched (by whom, the goal, time left, what is happening now) and, collapsed, what agents did earlier today. Windows notifications report finished and expired watches and replies that need you. Codex sessions get a link that opens them; Claude Code sessions show by name, because Claude's desktop app cannot yet open an existing session by link.

Direct remote writes require a stable idempotency key. The operation journal is saved before dispatch, survives restarts, rejects changed payloads under the same key, and returns recorded results on replay. Interrupted operations become uncertain and are never automatically resent. Inspect `get_operation` and reconcile WhatsApp before further action. Message IDs and ACKs are returned; server acknowledgement is distinct from recipient delivery/read receipts.

Drafts, operation outcomes, checkpoints and events persist in local `agent-state.json`. Tasks carry the original user instruction and versioned checkpoints; another agent chat can resume them. Events have independent replay cursors and finite retention. Reconcile history after app downtime, disabled access or reported gaps. Due-task events do not execute a model. Unattended monitoring needs the agent host's scheduler, arranged only when the user requests it; monitors should stay quiet without actionable changes.

File sending/downloading supports up to 100 MiB. Voice notes are audio files; understanding/transcription depends on the host agent's tools. Downloads never overwrite an existing file. Group/admin operations remain subject to WhatsApp's permissions.

## Data and practical limits

The app pins WA-JS 4.7.2 and injects its browser-side integration into each existing WhatsApp page. WhatsApp does not publish these internal interfaces, so updates can break capabilities. `account_status` reports readiness and available functions; a loaded library does not prove a feature works against every client version. Unsynced, deleted, disappearing or view-once history/media may be unavailable. An account still downloading history must not be treated as having no chats.

Duet adds no cloud relay or telemetry. WhatsApp communicates with its normal services; content an agent reads enters that agent's model-provider context. Stored drafts, events and checkpoints can contain private conversation content. Keep the portable data private. Do not read session databases, tokens or cookies directly for agent work.

The authenticated bridge binds only to `127.0.0.1`, uses a random ephemeral bearer secret, rejects browser-origin requests and validates tool arguments. Disabled accounts are enforced inside the app. No arbitrary agent JavaScript or public debugging port is exposed. Remote pages have sandboxed renderers, no Node integration and no preload bridge. Same-user local processes are outside this isolation boundary.

The portable Windows build is unsigned and updates manually: run `npm test`, build to a scratch folder with `node scripts/package.mjs --out=work/build-<name>`, close Duet, back up `release/WhatsApp-Duet-win32-x64/resources/app.asar`, copy the new `app.asar` over it and restart Duet. Shortcuts and agent MCP configs all point to that one release folder. The local Mac build uses an ad-hoc signature, with no Developer ID or notarization. Camera/microphone access has native permission prompts. Calling, notifications and platform integrations need their own live checks.

## Development and verification

```powershell
npm ci
npm test
npm run smoke
npm run package
npm run verify:packaged
```

Use `npm.cmd` instead of `npm` in Windows PowerShell if its script policy requires it. Packaging defaults to the host platform/architecture, excludes profiles and refuses to overwrite an existing release. `npm run package:mac` must run on a Mac for native signing. See MAC_SETUP.md for the full Mac workflow.

Unit/integration checks cover bridge authentication/origin rejection, MCP initialization and instructions, durable operations across restart, uncertainty recovery, checkpoint conflicts and navigation. Local Electron fixtures exercise isolated accounts, persistent switches, history/search pagination, media transfer, event capture, once-only drafts, readiness checks, full-height/collapsible geometry and disabled-account enforcement. Packaging verification uses an isolated disabled profile and excludes session data.

The user-approved self-chat test on the first account also verified real text sending, replay without duplication, receipts, editing, reactions, document send/download and deletion of only the two test messages. This does not establish live coverage for every group/admin action, calls or notification behavior.
