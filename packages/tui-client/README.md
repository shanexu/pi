# @earendil-works/pi-tui-client

The terminal side of a Pi session that runs in another process. It connects to a session server over a Unix socket, draws the transcript and the prompt editor, sends prompts, aborts and extension answers, and exits when the attachment ends.

```sh
pi serve                        # in one terminal, prints the socket path
pi attach --socket <path>       # in another
```

Running `pi` in a terminal starts the server and this client in one process, so a normal start needs neither command. `--tui-mode fullscreen` (the settings default) and `--tui-mode regular` both run here; `EXPERIMENTAL_LEGACY_INTERACTIVE=1` keeps the in-process interactive mode instead.

## What it provides

- `runAttachedClient({ socketPath, cwd, tuiMode, logDirectory, fdPath?, client?, terminal?, showHardwareCursor?, fullscreenCopyOnSelect?, fullscreenWheelScrollLines?, fullscreenScrollbar?, signal? })` runs one attachment and resolves with the exit code. The launcher resolves the TUI mode and fullscreen settings; the client builds `TuiMainScreen` or `TuiAltScreen` through `createInteractiveTui` (`src/renderer.ts`) and lays the fullscreen layout out with `createChatViewport` (`src/chat-viewport.ts`).
- `AttachClient` is the protocol client under it: it connects, folds the stream into `RenderState`, and reports state and record listeners.
- `ClientEditor` is the prompt editor: Enter sends, Escape aborts, Ctrl+D detaches, double Escape on an empty editor follows `doubleEscapeAction` (`tree`, `fork`, or `none`), and input history persists in `<agent-dir>/input-history.json`.
- `handleExtensionUIRequest` draws the extension dialogs and fire-and-forget effects an attached terminal supports.
- The transcript renders the same entries as the in-process interactive mode: user and assistant messages, thinking blocks, tool call and result rows keyed by `toolCallId`, bash execution blocks, compaction and branch summaries, custom messages and entries, skill invocations, images resolved through the session's blob store, notices, and mermaid diagrams through `markdownTransformers`.
- The footer (`src/components/footer.ts`) draws the directory, git branch, session name, token and cost totals, latest cache hit rate, context percentage, model and routed model from the `FooterState` the server answers to `get_footer`. `WorkingIndicatorComponent` shows the spinner row while the session streams, and the rows above the editor list steering and follow-up messages waiting in the queue.
- The command layer (`src/commands/`) parses what the user types, runs the built-in commands the server's records support, sends everything else, and never lets a command reach the model as text. `/bug` drives the server-side report flow, and startup shows unnotified crashes from `<agent-dir>/crashes.json`.
- `CombinedAutocompleteProvider` completes `/` from the client's built-ins plus the session's own commands, including source tags, descriptions, conflict diagnostics, and argument completions, and `@` from files in the session's working directory; the launcher passes the `fd` binary (`fdPath`) that powers the file walk.
- `prompt-images.ts` prepares clipboard, pasted, and dropped images (EXIF orientation, resizing to `terminal.imageWidthCells`, encoding limits) and tracks `[Image #n]` markers and chips. `mermaid.ts` and the shared markdown transformer types render diagrams in the transcript.

The package owns the keybinding ids it adds on top of `@earendil-works/pi-tui` (`APP_KEYBINDINGS`) and the theme and message components shared with the in-process terminal UI. `@earendil-works/pi-coding-agent` re-exports them, so extensions keep importing `@earendil-works/pi-coding-agent` for themes, keybindings and the message components.

## Design

The client is a reduce-and-render loop over a versioned record stream. A snapshot establishes state; events change it; the client never infers what the server already knows, so a reattach is a new snapshot rather than a replay. It assumes nothing about the terminal being a TTY beyond what `@earendil-works/pi-tui` needs, and its tests drive it through a virtual terminal.

## Development

```sh
npm --prefix packages/tui-client run build   # coding-agent resolves this package through dist/
cd packages/tui-client && node ../../node_modules/vitest/dist/cli.js --run
```
