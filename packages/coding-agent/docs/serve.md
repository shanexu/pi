<a id="session-server-and-attach"></a>

# Session Server and Attach

A session can run in one process and take its terminal from another. The process that owns the session serves it on a Unix socket; a client connects, receives the current state, and sends prompts, aborts, and extension answers. Running plain `pi` does both in one process, so a terminal start behaves as it did.

## Commands

```sh
pi serve                       # serve this session, print its socket, run until interrupted
pi attach <session-id>         # attach to the session with that id
pi attach --socket <path>      # attach to the socket serve printed
```

`pi serve` writes exactly one line to stdout and nothing else:

```json
{"socketPath":"/Users/you/.pi/agent/run/<session>.sock","sessionId":"<session>"}
```

The socket lives under the agent directory's `run/` folder unless `--socket` or an environment override names another path. A second serve for the same socket replaces a stale file; a live socket is refused rather than taken over.

`pi attach` requires either a session id or `--socket`. Bare `attach` is an error.

## One client at a time

A session has one client. A second client receives a `bye` with `reason: "busy"` and attaches nothing. When the client detaches, the session keeps running: `Ctrl+D` on an empty prompt or `Escape` twice detaches, and the same session accepts a new client afterwards.

A new attachment receives a snapshot first and only the events after it. Events the session produced while detached are not replayed as a stream; the snapshot carries the messages, entries, queue, and the work in flight, and the client renders what is there. A detach during a run therefore reattaches with the partial assistant message and the running tool calls visible.

## What an attached client shows

The attached client renders the transcript (user and assistant messages, thinking blocks, tool rows with results, bash executions, compaction and branch summaries, custom messages, skill invocations, images from the session's blob store, and notices including cache warming, usage, version updates, and crashes), the prompt editor, the two-line footer (directory, branch, session name, token and cost totals, cache hit rate, context percentage, model), a working spinner while the session streams, queued steering and follow-up rows above the editor, pending image chips, and extension UI requests it can draw: `select`, `confirm`, `input`, and `editor` dialogs, notifications, status rows, widgets, title changes, editor prefill, working-state overrides, footer/header status, and editor text. The startup header shows the version, logo, resources, model scope, hints, and diagnostics. The footer state is served by `get_footer`.

The client records crashes and terminal loss in `<agent-dir>/crashes.json`, shows the unnotified crash on the next start, prints resume instructions when exiting a fullscreen session, and detaches cleanly on `SIGTERM`, `SIGHUP`, and `SIGBREAK`. `Ctrl+Z` suspends the client; stream errors from a dead terminal are recognized instead of being reported as crashes.

The client supports `/bug` end to end: it collects the crash/session context from the server, asks the session model for a summary, and uploads the bundle or exports a zip through the server machine.

## Commands and input help

The attached client runs the commands that need nothing the server does not already publish. A command it runs never reaches the model as text.

| Command | Effect |
| --- | --- |
| `/help` | Lists the commands this client runs and the ones it does not |
| `/model [provider/model]` | Sets the session model; bare `/model` opens the model selector |
| `/thinking [level]` | Sets the thinking level; bare `/thinking` opens the thinking selector |
| `/theme` | Opens the theme selector |
| `/compact` | Compacts the session context |
| `/new` | Starts a new session in the same server |
| `/name <name>` | Sets the session display name |
| `/session` | Shows the session id, name, file, model, and thinking level |
| `/status` | Shows message counts, tokens, cache reads and writes, cost, and context usage |
| `/export [path]` | Exports the session as HTML (or JSONL by extension) and reports the path |
| `/copy` | Copies the last assistant message to the clipboard |
| `/settings` | Opens the settings selector |
| `/tree` | Opens the session tree navigator |
| `/scoped-models` | Enables or disables models for cycling |
| `/import` | Imports a JSONL session file |
| `/bug` | Reports a bug with crash/session context, upload or zip |
| `/changelog` | Shows changelog entries |
| `/hotkeys` | Shows all keyboard shortcuts |
| `/fork` | Forks from a previous user message |
| `/clone` | Duplicates the session at the current position |
| `/trust` | Saves the project trust decision |
| `/login [provider]` | Signs in to a provider |
| `/logout` | Signs out of a provider |
| `/resume` | Resumes another session |
| `/reload` | Reloads keybindings, extensions, skills, settings, and themes |
| `/quit` | Detaches from the session; the server keeps running |

`/share` is the only interactive-mode command still unsupported in the attached client; it reports that and points at `EXPERIMENTAL_LEGACY_INTERACTIVE=1` instead of being sent to the model.

The prompt editor also provides:

- `!cmd` runs a shell command and keeps its output out of the model's context; `!!cmd` runs it and sends the result to the model.
- `@` completes file paths from the session's working directory and `/` completes slash commands, including commands the session registers, with source tags, descriptions, conflict diagnostics, and argument completions for model, thinking, login, and extension commands. `fd` powers the file walk; when the launcher cannot find it, `@` completes nothing.
- `Up` and `Down` recall input history, persisted in `<agent-dir>/input-history.json` across attachments and seeded with the session's earlier user messages.
- `Ctrl+V` pastes copied files as quoted paths in `!` bash mode and newline-separated paths otherwise; an image from the clipboard or a pasted/dropped image file path becomes a prepared image attachment (resized and EXIF-oriented to `terminal.imageWidthCells`), shown as an `[Image #n]` marker and chip that can be removed by deleting the marker.
- `Ctrl+G` opens the current prompt in `$VISUAL`/`$EDITOR` (nano, or notepad on Windows) and puts the saved text back on return.
- Double `Escape` on an empty editor opens the tree, opens fork, or does nothing according to `doubleEscapeAction`; `Ctrl+C` twice detaches.

## Extensions

Extensions run in the server. Their `ctx.mode` is `"server"` and `ctx.hasUI` is `true`. Dialog methods (`select`, `confirm`, `input`, `editor`) cross the protocol, as do `notify`, `setStatus`, `setWidget` with string lines, `setTitle`, `setEditorText`, working-state methods, and status updates. Extension command argument completions (`getArgumentCompletions`) cross the protocol; command conflicts with built-ins are reported as startup diagnostics. Component factories (`custom()`, `setFooter`, `setHeader`, `setEditorComponent`, widget factories), terminal input listeners, autocomplete providers, and theme switching are unsupported or no-ops in server mode; `custom()` resolves `undefined`. Use `ctx.mode === "tui"` to guard terminal-only UI.

`custom()` components cannot cross the wire because they are arbitrary terminal components with keyboard and mouse handlers. Extensions that need a custom screen should check `ctx.mode === "tui"` and use the data dialog methods otherwise.

## Compatibility

The socket path, protocol records, and version negotiation are documented in `packages/protocol` (`src/records.ts`, `src/events.ts`). The server and client compare protocol versions in the handshake; a mismatch ends the attachment with exit code `3` and names both versions.

The socket is a local transport: the server and the client run on the same machine. Client exit codes are `0` for a clean end, `2` when another client holds the session, `3` for a protocol mismatch, `129` when the terminal goes away, and `1` for crashes or other errors.

## Socket path

The path is `<agent-dir>/run/<session-id>.sock`, or `$XDG_RUNTIME_DIR/pi/<session-id>.sock` when `XDG_RUNTIME_DIR` is set. `--socket` replaces it for one serve, and `pi attach --socket` must then name the same path. Session ids are validated before they become file names.

## Legacy path

Set `EXPERIMENTAL_LEGACY_INTERACTIVE=1` to keep the whole session and terminal in one process without the server, for one release. `PI_STARTUP_BENCHMARK` also stays in-process because it measures that mode. `--tui-mode`, the `tuiMode` setting and `pi attach` all run in the attached client: `fullscreen` draws on the alternate screen with the chat viewport, text selection, copy-on-select, wheel scrolling, the scrollbar, mermaid rendering, and search; `regular` draws on the main screen. `fullscreenExitOutput` controls whether a fullscreen exit prints the transcript or only a resume hint.
