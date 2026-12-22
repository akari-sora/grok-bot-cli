---
"grok-bot-cli": patch
---

Refresh a box address that no longer exists (the proxy's 404 `pod_not_found`)
once and retry once, and send the `gatewayPortToken` from EnsureSandBox as
`x-anyrun-port-token`, so `gbot thread` works after the box was replaced.
