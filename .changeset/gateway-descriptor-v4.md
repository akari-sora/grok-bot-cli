---
"grok-bot-cli": patch
---

Read Grok Bot gateway descriptor version 4, which desktop builds write from
2026-12-08. It keeps the version 2/3 `entries` layout; other unknown versions
are still rejected.
