# @earendil-works/pi-protocol

The contract between a pi session server and any client attached to it.

It holds the client-to-server records, the server records, the session snapshot, and the
extension UI request/response pairs. It has no runtime dependencies and is built on Node
streams and sockets by the packages that use it.

## Dependency rule

This package may import `@earendil-works/pi-ai` and `@earendil-works/pi-agent-core` only.
If a type here comes from `coding-agent`, it belongs on the client or server side instead.
The rule exists so a client can be built without pulling in the whole agent.

## Drift

The server maps its own events to these records (`toWireEvent`). A field added to a
server-side event type breaks that mapping at compile time until this package represents
it, so a forgotten record is a build error rather than a missing field on the wire.

`PROTOCOL_VERSION` must match in `hello` and `welcome`; a mismatch ends the connection.
