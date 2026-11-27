# Duet on an M3 MacBook Air

This is a source handoff for a native Apple Silicon build. It contains no linked WhatsApp accounts, messages, credentials, installed dependencies or Windows binaries. Link your own accounts after installation. This app is independent of WhatsApp and Meta.

The shared application tests and Windows Electron fixture have passed. **A Mac build and live Mac use have not yet been verified.** The checks below must run on your Mac before calling this installation verified. Do not treat the Windows verification report as a Mac test result.

## Ask Codex to set it up

Extract the ZIP to a local folder outside Google Drive (for example `~/Documents/WhatsApp-Duet`), open that folder in Codex, and give it this request:

> Set up this Duet source package on my Apple Silicon Mac. Read MAC_SETUP.md first. Check native arm64 Node, install the locked dependencies, run tests and the isolated Electron smoke fixture, build and verify the Mac app, then install it with setup:mac. Register the generated mac-mcp-config.json in my Codex MCP settings while preserving my existing configuration. Open Duet and wait for me to link my own WhatsApp and enable the account's MCP access switch. Then verify account_status, chat search and message reading without sending anything. Report any failure accurately. Do not disable Gatekeeper, SIP or Electron's sandbox, copy another person's profile, or enable MCP access by editing settings. Do not send messages, delete anything, or change group membership without my explicit instruction.

## Requirements

- Apple Silicon Mac (M1/M2/M3 or newer); native `arm64` Node.js 22.12 or newer. Node 24 LTS is a suitable choice. Avoid an Intel Node process under Rosetta.
- macOS Ventura 13 or newer (the Electron 45.2.1 runtime's minimum).
- Internet access for the locked npm/Electron downloads and WhatsApp Web.
- Codex already installed and a phone running your own WhatsApp account.
- Working macOS `codesign` and `plutil` tools. Signing here is local ad-hoc signing, not Apple Developer ID signing or notarization. No Apple Developer account is used.

From the extracted folder:

```sh
node -p 'process.platform + " " + process.arch + " " + process.version'
npm ci
npm test
npm run smoke
npm run package:mac
npm run verify:packaged
npm run setup:mac
```

The first command must say `darwin arm64` and a supported Node version. `npm ci` installs the exact lockfile and downloads Mac Electron on the Mac. Never reuse a Windows `node_modules` or `.exe`.

The fixture uses synthetic accounts in a temporary profile, contacts no real WhatsApp service and sends no real messages. It checks account isolation, history/search, media, durable workflows and kill switches. A test run must exit successfully and print `passed: true`.

`package:mac` creates `release/WhatsApp-Duet-darwin-arm64/WhatsApp-Duet.app`. It signs locally and fails if signing fails. Existing release folders are not overwritten. `verify:packaged` checks the native executable architecture, strict code signature, camera/microphone descriptions, exclusion of private data and packaged MCP handshake with all 32 tools. It keeps both test access switches off and does not launch or read the real profile.

`setup:mac` installs into `~/Applications/WhatsApp-Duet.app`, verifies the copied signature and writes `mac-mcp-config.json` with paths specific to this Mac. It refuses to replace an existing app or configuration file. It does not change Codex settings, link WhatsApp or enable agent access.

## Connect Codex

Have Codex register the generated configuration, using its MCP settings or the CLI. The CLI syntax is:

```text
codex mcp add whatsapp-duet --env ELECTRON_RUN_AS_NODE=1 --env DUET_APP=<executable> --env DUET_DISCOVERY=<discovery-path> -- <executable> <mcp-script>
```

Use the exact absolute values from `mac-mcp-config.json`. Pass them as separate argument values or quote paths correctly; Mac user and app paths can contain spaces. Check an existing `whatsapp-duet` registration before changing it. If the CLI is unavailable, merge just this server into the existing Codex MCP settings; JSON is a description of the server, not a TOML config file. Preserve unrelated settings. Restart/reconnect Codex or open a new chat to load the tools.

The installed Electron executable runs the MCP server itself, so a terminal Node process is not required for everyday MCP use after installation. The MCP instructions are included in the server; no Windows helper or extra skill is needed.

## First use and final verification

1. Open `~/Applications/WhatsApp-Duet.app`. Each account starts unlinked and its MCP switch starts off. Link one or both slots using WhatsApp on your own phone: Settings > Linked devices > Link a device.
2. Confirm manual chat browsing and text entry, Command-C/V/A, resizing, split/single view and the collapsible sidebar. The initial window fits the display work area.
3. Enable the intended account's MCP access switch manually. Ask Codex to call `list_accounts`, then `account_status` for that exact account. Confirm `ready` and the expected self ID, then search/read a chat you choose. An unused second account can remain unlinked and disabled.
4. Quit Duet and ask Codex to read that same enabled account. Confirm the installed app starts in the background and the account stays linked. With all MCP switches off, account operations must be denied and must not relaunch the app. Metadata from `list_accounts` can still be available.
5. Try a voice note, camera permission, notifications and any calling functionality you need. macOS may request Camera/Microphone permissions. If denied, adjust System Settings > Privacy & Security for Duet, then restart it. These integrations require real-device checks and are not established by the synthetic fixture.
6. Only if you explicitly want a send test, choose your own self-chat and authorize the exact test. Ordinary setup/read verification must send nothing.

Profiles, sessions and workflow state live in `~/Library/Application Support/WhatsApp Duet`, outside both the `.app` and extracted source folder. Do not upload or sync that directory, or share it with another person. Rebuilding/replacing the app must preserve it. The window close button quits Duet, as on the original Windows app; Dock activation restores an existing hidden/minimized window.

## If a check fails

Stop at the failing check, retain its error and fix the cause before claiming success. Do not bypass macOS protection or remove quarantine recursively. Build from the reviewed source on the Mac; this handoff is not a prebuilt notarized Mac download. If macOS still blocks the locally built app, inspect the signature and exact macOS warning first. Do not repeatedly relink or delete profile data to solve an unrelated startup error.

WhatsApp changes can break the unofficial WA-JS integration on either platform. Deleted/disappearing media and history not synced to a linked device may be unavailable. Successful local tests do not establish every group/admin operation, call, notification or media format.

References: [Electron platform support](https://github.com/electron/electron/blob/v45.2.1/README.md), [Electron macOS media permissions](https://www.electronjs.org/docs/latest/api/system-preferences#systempreferencesaskformediaaccessmediatype-macos), [Electron code signing](https://www.electronjs.org/docs/latest/tutorial/code-signing), [Codex MCP configuration](https://developers.openai.com/codex/mcp/).
