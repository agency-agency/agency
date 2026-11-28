# @agency/rpc

Line-delimited JSON-RPC 2.0 over a local Unix socket: the wire, the server, the client, launch tokens and the environment names the core and the floor share.

## Use this package

- `createControlServer({ path, onHello, dispatch, onError })` listens in a 0700 directory with socket mode 0600, removes a leftover socket only after a connect to it failed, and keeps one identity per connection. A stream is a call whose answer is followed by notifications named after its method.
- `ControlClient.connect(path)` calls and subscribes; `ControlError` is the error on both sides of the wire. It is an `AgencyError`: `code` is the kind (`not_found`, `invalid_params`, `forbidden`, `unavailable`, `blocked`, `conflict`, `later`, `internal`) and `rpcCode` is the JSON-RPC number.
- `issueToken` and `readToken` hand a worker its launch token through a file; the floor stores only the sha256 and compares it in constant time.
- `controlSocketPath`, `workerSocketPath` and `ENV` are the one environment scheme (`AGENCY_FLOOR_SOCKET`, the worker's launch variables).

## Known Limitations and Deferred Work

- Unix sockets only; a path over 107 bytes is refused.
- A line is at most 1 MiB in either direction; a peer that sends more is cut off.
- No batch requests: an array is not a JSON-RPC message here.
