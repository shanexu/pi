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

The attached client renders the transcript (user, assistant, thinking, tool rows), the prompt editor, the model and thinking status, and extension UI requests it can draw: `select`, `confirm`, `input`, and `editor` dialogs, notifications, status rows, widgets, title changes, and editor prefill. Terminal-only behavior of the interactive mode, such as shell escapes and session switching via the full palette, is not part of the attached client yet.

## Compatibility

The socket path, protocol records, and version negotiation are documented in `packages/protocol` (`src/records.ts`, `src/events.ts`). The server and client compare protocol versions in the handshake; a mismatch ends the attachment with exit code `3` and names both versions.

The socket is a local transport: the server and the client run on the same machine. Client exit codes are `0` for a clean end, `2` when another client holds the session, `3` for a protocol mismatch, and `1` for anything else.

## Socket path

The path is `<agent-dir>/run/<session-id>.sock`, or `$XDG_RUNTIME_DIR/pi/<session-id>.sock` when `XDG_RUNTIME_DIR` is set. `--socket` replaces it for one serve, and `pi attach --socket` must then name the same path. Session ids are validated before they become file names.

## Legacy path

Set `EXPERIMENTAL_LEGACY_INTERACTIVE=1` to keep the whole session and terminal in one process without the server, for one release. An explicit `--tui-mode` and `PI_STARTUP_BENCHMARK` also stay in-process.
