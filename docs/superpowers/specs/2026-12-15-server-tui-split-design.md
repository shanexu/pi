# Splitting Pi into a server process and a TUI client

Status: draft for approval. Date: 2026-12-15.

## Intent

Today one process owns everything: `AgentSession` (agent loop, tools, extensions, session file) and the terminal UI
(`packages/coding-agent/src/modes/interactive/interactive-mode.ts`, 7494 lines, reads stdin, renders with
`packages/tui`). There is no boundary between them, so a different TUI cannot reuse the agent, and a different agent
cannot drive our TUI.

We want the agent and the TUI to be separately implementable. A TUI (ours or a third party's) talks to a server that
owns the session. A server (ours or a third party's) drives our TUI. The only contract between them is a versioned
wire protocol.

The motivation is architectural isolation, not remote access. Remote access, multi-user, and TLS are out of scope and
must not shape v1.

## Goals

- G1. `@earendil-works/pi-protocol` is the only thing both sides share: wire types, version, framing, capability names.
- G2. `pi serve` is a process that owns exactly one session and listens on a unix socket.
- G3. `pi attach` is a TUI process that connects to that socket and drives the session.
- G4. Detaching does not stop the session; a later attach rebuilds the view from a snapshot and continues.
- G5. Extensions, sessions, compaction, retries, and tool execution keep working in the server. What cannot cross the
  boundary is named explicitly, not silently degraded.

## Non-goals (v1)

- Remote or multi-user access, authentication beyond file permissions, TLS.
- One daemon holding several sessions.
- Several clients attached at once.
- Extensions contributing terminal UI code (`custom()`, editor components, themes, `onTerminalInput`) to a client.
- Running extension UI code on the client side.

## Anti-goals

- The TUI client importing anything from `coding-agent`.
- The server importing `packages/tui`.
- Protocol types depending on `coding-agent` internals.
- Carrying executable code across the boundary (the p2/Chord facet model).

## Constraints

- Repo rules: erasable TypeScript only, no `any`, tagged unions instead of `in` checks, no runtime type checks on
  values the types already guarantee, `npm run check` clean.
- `packages/tui` stays a generic renderer; it must not learn about sessions or the protocol.
- Existing session files stay readable and writable by the server; the client never writes them.
- The stdio RPC suite (`packages/coding-agent/test/rpc*.test.ts`) is the conformance baseline for the protocol.

## Approaches considered

**A. Socket-ize the current RPC protocol.** Smallest change: wrap `modes/rpc/rpc-mode.ts` in a unix socket listener.
No handshake, no version, no replay, no multi-client semantics. Cheap now, but the protocol shape is "commands in,
events out, one pipe connection", and every missing piece (versioning, reconnect, attach) has to be retrofitted onto
it later, after clients exist.

**B. Make RPC the versioned session protocol, v1 (chosen).** Extract command handling from transport, define v1
records (handshake, capabilities, sequenced events, snapshot, shutdown), and serve them over a unix socket. The
existing 30+ commands already cover the session surface used by interactive mode, so this is a re-cut, not a rewrite
of agent behavior. Costs a breaking change to the stdio RPC interface, a new package, and a real specification.

**C. Code over the wire.** Serialize extension UI code and run it in a client sandbox, as `apps/p2` does with Chord
facets. Highest fidelity, but makes `pi-tui`'s component API part of the protocol, so neither side is independently
implementable. Rejected: it contradicts the point of the split.

## Design

### 1. Packages and dependency direction

```
pi-protocol   ->  pi-ai, pi-agent-core        (wire types only)
coding-agent  ->  pi-protocol                  (server: pi serve, stdio mode)
tui-client    ->  pi-protocol, pi-tui, pi-ai   (client: pi attach, shared renderers)
```

- `packages/protocol` (`@earendil-works/pi-protocol`): `PROTOCOL_VERSION = 1`, client/server record unions, capability
  constants, JSONL framing (`encodeRecord`, `decodeRecord`, LF only, no Unicode line separators), and the version
  check. It may use `pi-ai` and `pi-agent-core` types because message shapes are already the session wire format; it
  must not import `coding-agent`.
- `packages/coding-agent`: `pi serve`, the transport-agnostic command router, the socket-backed
  `ExtensionUIContext`, and a rewired `--mode rpc` that speaks v1 over stdio.
- `packages/tui-client`: `pi attach`, the event reducer that turns records into view state, and the rendering code
  moved out of `modes/interactive` (phase 2). `coding-agent` may import renderers from it during the transition; the
  edge disappears when interactive mode is deleted.

### 2. Records

One JSON object per line, LF terminated, UTF-8. Every record has `type`. Client records:

| Record | Fields | Meaning |
|---|---|---|
| `hello` | `protocol`, `client {name, version}`, `capabilities[]`, `resume? {seq}` | First record on every connection |
| command | today's `RpcCommand` shapes (`id`, `type`, …) | Same commands, same semantics |
| `extension_ui_response` | `id`, value fields | Answer to a dialog |
| `shutdown` | — | Ask the server to stop |

Server records:

| Record | Fields | Meaning |
|---|---|---|
| `welcome` | `protocol`, `server {name, version}`, `capabilities[]`, `session {id, cwd, name}`, `blobsDir`, `seq` | Handshake reply |
| `state_snapshot` | `seq`, `session`, `model`, `thinkingLevel`, `entries[]`, `queue {steering, followUp}`, `inFlight? {message, contentIndex, tools[]}` | Full view state at `seq`; image content carries `blob:sha256:` refs |
| `response` | today's shape plus `seq` | One per command |
| event | today's `AgentSessionEvent` JSON plus `seq` | Stream activity |
| `extension_ui_request` | today's shape plus `seq` | Data-only UI requests |
| `bye` | `reason`, `message` | Server is closing (`shutdown`, `protocol_mismatch`, `busy`) |

`seq` is one monotonic counter per server process, starting at 1, shared by all records the server emits. A client
applies records in order and discards anything at or below the snapshot's `seq`.

Capabilities are strings both sides advertise and ignore when unknown: `events.delta`, `snapshot.v1`,
`extension_ui.data`, `bash.stream`.

### 3. Connection lifecycle

- `pi serve` resolves cwd, model, session, extensions exactly like `pi` does, then binds a unix socket and prints
  `pi attach <session-id>`.
- Default socket: `$XDG_RUNTIME_DIR/pi/<session-id>.sock`, falling back to `<agent-dir>/run/<session-id>.sock`.
  Directory mode `0700`; socket mode `0600`; a stale socket file is removed only after a connect probe fails.
- One client at a time. A second connection gets `bye {reason: "busy"}` and is closed.
- EOF on the socket is detach, not shutdown: the server finishes any run in progress and keeps idling. `shutdown`, a
  signal, or a configured idle timeout stops it. On stdio the parent process is gone, so EOF detaches and the process
  exits once the session is idle; this preserves today's RPC teardown for embedders.
- This differs from today's RPC rule, where stdin EOF shuts down immediately even mid-run.
- On connect: `hello`, then `welcome`, then `state_snapshot`, then live records. A protocol mismatch answers
  `bye {reason: "protocol_mismatch"}` and closes.

### 4. Replay and reconnection

There is no replay buffer. The session file is the history, and `entries` in the snapshot is that history, so a
reconnecting client renders exactly what a fresh session load renders. Events emitted while no client was attached
are not re-sent; the snapshot already contains their effects.

In-flight work is what the session file does not contain. The snapshot carries it when the server is mid-stream:

- `inFlight.message` is the partial assistant message and `contentIndex` the position the next delta appends to.
- `inFlight.tools[]` holds one entry per running tool call, `{toolCallId, toolName, text}`, where `text` is the
  output accumulated so far. Tool results only reach the session file when the tool ends, so without this a client
  attaching during a long `bash` call would show an empty card until the call finishes.

The server keeps these two buffers because it already emits the events that fill them; both are bounded by one
message and the running tools. A tool that ends while detached has its result in the session file by the time the
snapshot is taken, so it renders from `entries`. Extension status lines and widgets are not part of the snapshot and
must be re-established by the extension on the next `setStatus`/`setWidget` call.

### 4a. Images and large output

Session entries and snapshots carry image references, not bytes. The server owns a content-addressed store at
`<agent-dir>/blobs/<sha256>`: writing an image hashes its decoded bytes, writes the file once (idempotent, so one
screenshot pasted into two sessions costs one file), and returns `blob:sha256:<64 lowercase hex>`. The persisted
entry keeps the `ImageContent` shape with `data` holding the ref. Base64 shorter than 1 KB stays inline, where a
file round trip costs more than the bytes. Loading resolves refs back to base64 before the message reaches the
model, so providers and tools never see the difference. Sessions written before the change, with inline base64,
load unchanged.

The snapshot reuses those refs: `entries` carries the same `blob:sha256:` strings and `welcome` carries `blobsDir`,
so the client reads the file over the shared filesystem. A session with fifty screenshots attaches with fifty
70-byte strings instead of tens of megabytes of base64. A client that cannot read the server filesystem (a future
remote transport) will need a `read_blob` command; that is carry-over, as is garbage collection of unreferenced
blobs, which are otherwise leaked by compaction and session deletion. Large tool output is not externalized in v1:
tool truncation plus the bounded in-flight buffer cover the visible cases, and an `artifact://` spill is carry-over.

### 5. Command surface

v1 exposes the current `RpcCommand` union unchanged (`prompt`, `steer`, `follow_up`, `abort`, `clear_queue`,
`new_session`, `get_state`, `get_messages`, model and thinking commands, queue modes, compaction, retry, `bash`,
session stats, export, switch/fork/clone, entries/tree, last assistant text, set name, `get_commands`) plus
`shutdown`. The command set is the session API; adding a command is a version-compatible addition, removing or
changing one is a version bump.

Client-side concerns stay client-side: editor text and history, `@` file completion (the client reads the
filesystem), image file reads, terminal notifications, keybindings, theme.

### 5a. Breaking changes

Both transports speak v1: `--mode rpc` over stdio and `pi serve` over a unix socket. The stdio interface gains
`hello`/`welcome`, `state_snapshot`, per-record `seq`, and `bye`, and EOF becomes detach instead of shutdown. There is
one implementation, one test suite, and one specification. `RpcClient`, `docs/rpc.md`, `docs/rpc-commands.md`, and
`docs/json.md` are updated in the same change, and the changelog records the breaking wire change.

### 6. Extensions across the boundary

Extensions keep running in the server. Their `ctx.ui` becomes a socket-backed `ExtensionUIContext` that emits
`extension_ui_request` records and awaits `extension_ui_response`.

- Data primitives work: `select`, `confirm`, `input`, `notify`, `setStatus`, `setTitle`, `setWidget` with `string[]`
  content, `setWorkingMessage`, `setWorkingIndicator`.
- Rich primitives do not: `custom()`, `setWidget`/`setFooter`/`setHeader` with component factories,
  `setEditorComponent`, `addAutocompleteProvider`, `onTerminalInput`, theme switching. They are documented no-ops,
  as in today's RPC mode.
- `ExtensionMode` gains `"server"`; `ctx.mode` reports it, so extensions can guard. Extensions that only check
  `mode === "tui"` keep working unchanged.
- Pending dialogs resolve `undefined` when the client detaches; the extension sees a cancellation, not a hang.
- Client-side extension APIs (a second extension surface that runs in the TUI process) are carry-over work. The
  protocol does not reserve records for them in v1.

### 7. Client (`pi attach`)

The client owns the terminal, the editor, keybindings, completion, and rendering. It sends commands and reduces
events into view state. It never touches the session file.

Phase 3 target: the same screen a user sees today — message list with markdown and syntax highlighting, tool call
cards, thinking blocks, status footer, queue indicators, dialogs, `Ctrl+C` abort, session rename, model switching,
`/` command palette`. `pi attach --socket <path>` covers the explicit case; `pi attach <session-id>` resolves the
default path.

Once the client reaches parity, plain `pi` becomes server plus attach: it starts a server for the session and
attaches a client, and `Ctrl+C` detaches rather than stopping the session. A flag keeps the in-process mode
reachable for one release, then the in-process mode and the flag are deleted.

### 8. Failure modes

| Failure | Behavior |
|---|---|
| Server exits while attached | Client shows the exit reason and detaches; session file is intact and attachable again |
| Client exits while streaming | Run completes in the server; output lands in the session |
| Socket path exists but nothing listens | Connect probe fails; `pi serve` removes the stale file and binds |
| Extension throws in a dialog | Existing extension error path; no protocol effect |
| Unknown record from a newer server | Client ignores records it does not know, keyed on capability |

### 9. Security

v1 is local-only. Protection is filesystem permissions on the socket (`0600` in a `0700` directory) plus the existing
project trust flow in the server. No TCP listener, no token, no TLS. Adding a network transport later must add
authentication then. Blob refs read from session files pass one validator before reaching a path join (`64 lowercase
hex digits`, nothing else), because a session file is disk input that may have been edited.

### 10. Testing

- `packages/protocol`: round-trip encode/decode, LF-only framing, unknown-field tolerance, version mismatch.
- `coding-agent`: run the existing `rpc*.test.ts` assertions against an in-memory duplex and against a real unix
  socket, so one command suite proves both transports.
- Blob store: same bytes written twice leave one file, a ref with `..` or a short hash is rejected, images under 1 KB
  stay inline, and a session written before the change loads with its inline base64 intact.
- Reconnect test: attach, start a run, detach mid-stream, reattach, assert `state_snapshot.entries` equals the session
  file and `inFlight` matches the partial message.
- Detach test: EOF keeps the server alive and the run completes.
- `tui-client`: reducer tests from recorded event streams; renderer tests as today's component tests.
- Manual: `pi serve` in one terminal, `pi attach` in another, kill and restart the client, kill the server.

### 11. Phases

**Phase 1 — protocol and server.** New `packages/protocol`; externalize images to the blob store so history and
snapshots carry refs; extract the command router from `rpc-mode.ts` into a
transport-agnostic handler; add the socket transport; rebase `--mode rpc` on the same handler (breaking: `hello`,
`welcome`, `state_snapshot`, `seq`, `bye`); update `RpcClient`, `docs/rpc.md`, `docs/rpc-commands.md`,
`docs/json.md`. Deliverable: `pi serve` runs a session; a scripted client prompts, streams, and detaches. Rough size:
1,500 lines including tests.

**Phase 2 — move rendering.** Move theme and message/tool renderers from `modes/interactive` into
`packages/tui-client`; `interactive-mode.ts` imports them from there. No behavior change, no protocol involvement.
Mechanical but wide (6,000–8,000 lines of moves). This is what makes phase 3 a port rather than a rewrite.

**Phase 3 — the attach client.** `pi attach` using the moved renderers: editor, event reducer, snapshot rendering,
dialogs, footer, queue, abort, model switching, slash palette, images. Deliverable: daily-driving pi through the
socket. Rough size: 2,000 lines plus parity fixes.

**Phase 4 — carry-over.** Client-side extension API, several clients per session with a lease, TCP/TLS transport,
idle timeout policy. Recorded in `docs/slices.md`-style carry-over notes for this project when the plan is written.

Phases 2 and 3 keep both the in-process interactive mode and the new client working. That dual maintenance is
accepted: the renderers are shared from phase 2 on, so the overlap is the mode shell and the CLI entry point, not
two copies of the UI.

### 12. Left to the builder

Exact capability list, snapshot field selection, socket naming and stale-file probing, the shared in-memory duplex
test harness, `RpcClient` API for the new records, and how much of `interactive-mode.ts` survives as shared code
versus being deleted with the old mode.

## Decisions taken with the human partner

1. Both transports speak v1. The breaking stdio change is accepted (`5a`).
2. Reconnection includes in-flight tool output, not only committed history (`4`).
3. After phase 3, plain `pi` starts a server and attaches a client. Dual maintenance across phases 2–3 is accepted
   (`7`, `11`).
4. `ExtensionMode` gains `"server"`; the break for extensions that exhaustively switch on mode is accepted (`6`).
5. Images are externalized to a content-addressed blob store in both the session file and the snapshot, with inline
   base64 still read for old sessions (`4a`).
