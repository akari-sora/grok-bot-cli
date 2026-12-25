---
"grok-bot-cli": patch
---

Keep thread, mailbox and relay cursors stable when message bodies are temporarily
unavailable. Exclude user echoes from mailbox replies and let queued deliveries
to other Codex conversations proceed when one workspace is unavailable.

Handle early roster errors and avoid redundant lookups on box-only sessions.
Reject blank local targets, preserve app metadata during edits and stop before
overwriting damaged settings. Keep the source routine paused when Hermes cannot
confirm which job is running.
