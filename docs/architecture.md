# Newsweave architecture

```text
feeds.json / local RSS
   │ hourly fetch (ETag / Last-Modified)
   ▼
RSS entries ── configured fan-out feeds ──► child links
   │                                          │
   └──────────────────────┬───────────────────┘
                          ▼
             deterministic URL deduplication
                          ▼
          Fabric extraction + error rejection
                          ▼
             one text-model summary per item
                          ▼
             deterministic dedup + AI story grouping
                          ▼
          ranked selection (max 50, max 5 per feed)
                          ▼
                    daily email via Resend
```

The durable unit is an item, not a multi-stage document/chunk graph. An item
may have one or more source references and an optional parent digest
reference. Fan-out children inherit the parent's feed/category metadata while
retaining their actual URL and publisher.

Processing is idempotent. A `locks` table in SQLite prevents overlapping command runs. Failed items do not block publication. Items and all associated content,
summaries, provenance, and digests are removed after the configured retention period,
which defaults to seven days. Ingest skips feed entries published before that cutoff,
and `retention` runs VACUUM afterwards so the SQLite file shrinks.
