---
"grok-bot-cli": patch
---

Replace a descriptor gateway token that the box no longer accepts after it
slept and restarted: one refresh and one retry on a 401, as saved logins
already did.
