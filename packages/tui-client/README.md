# @earendil-works/pi-tui-client

The terminal side of a Pi session that runs in another process. It connects to a session server over a Unix socket, draws the transcript and the prompt editor, sends prompts, aborts and extension answers, and exits when the attachment ends.

```sh
pi serve                        # in one terminal, prints the socket path
pi attach --socket <path>       # in another
```

Running `pi` in a terminal starts the server and this client in one process, so a normal start needs neither command.

## What it provides

- `runAttachedClient({ socketPath, cwd, client?, terminal?, signal? })` runs one attachment and resolves with the exit code.
- `AttachClient` is the protocol client under it: it connects, folds the stream into `RenderState`, and reports state and record listeners.
- `ClientEditor` is the prompt editor: Enter sends, Escape aborts, Escape twice or Ctrl+D on an empty editor detaches.
- `handleExtensionUIRequest` draws the extension dialogs and fire-and-forget effects an attached terminal supports.

The package owns the keybinding ids it adds on top of `@earendil-works/pi-tui` (`APP_KEYBINDINGS`) and the theme and message components shared with the in-process terminal UI. `@earendil-works/pi-coding-agent` re-exports them, so extensions keep importing `@earendil-works/pi-coding-agent` for themes, keybindings and the message components.

## Design

The client is a reduce-and-render loop over a versioned record stream. A snapshot establishes state; events change it; the client never infers what the server already knows, so a reattach is a new snapshot rather than a replay. It assumes nothing about the terminal being a TTY beyond what `@earendil-works/pi-tui` needs, and its tests drive it through a virtual terminal.

## Development

```sh
npm --prefix packages/tui-client run build   # coding-agent resolves this package through dist/
cd packages/tui-client && node ../../node_modules/vitest/dist/cli.js --run
```
