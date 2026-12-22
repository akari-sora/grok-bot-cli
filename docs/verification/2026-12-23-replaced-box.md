# A replaced box and the port token (2026-12-23)

`gbot thread` answered `getAgentTranscriptTail failed: 404 Not Found` for every bot and group,
while `gbot wake --check` said `RUNNING`. Read-only calls with a real login on macOS, desktop app
1.14.0. No message text, token, host name, account id or bot id is recorded here.

| Address | Headers | `listAgents`, `getAgentTranscriptTail` | An unknown method |
| --- | --- | --- | --- |
| The one in the app's descriptor | the descriptor's | 404, empty body, no content type, `x-anyrun-error-source` set, `x-anyrun-failure-reason: pod_not_found` | the same 404 |
| The one EnsureSandBox `{ "wake": false }` names (another host) | gateway token only, as gbot sent | 404 `text/plain`, `The request could not be routed` | the same 404 |
| The same | gateway token and `x-anyrun-port-token` | 200 | 404 JSON, `failureCode: "gateway/unknown-method"` |

So the method was not removed. The descriptor named a box that had been replaced, and the
EnsureSandBox answer carries its routing token as `gatewayPortToken`, which gbot did not read.

- The app sends that value as `x-anyrun-port-token` when the answer has no `networkToken`, or has
  an `egressTunnelPortToken` too (read in the installed app bundle; no app file was changed).
- The box tail is current: for four bots and groups, the last ten entry ids and the newest `seq`
  matched `ListGrokBotTranscriptEntries`.
- With the fix, one `gbot thread` makes one EnsureSandBox call and one retry, and the retry answers
  200. `skills list` and `thread --root` also answered 200 from the box.
- No message was sent for this check: a send that meets a replaced box is covered by tests only.
- Not checked: `skills add` and `skills remove` on such a box, and Linux and Windows logins.
