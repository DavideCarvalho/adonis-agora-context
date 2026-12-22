---
'@adonis-agora/context': patch
---

Speed up hot-path context operations: cache resolved baggage keys on config swap, avoid allocations in tenant matching, `tenantId()`, `toBaggage`/`fromBaggage`, and resolve the active store once per `contextWriter.set()` patch.
