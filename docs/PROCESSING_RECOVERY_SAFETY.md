# Explicit preview recovery safety

Recovery is off by default. It applies only to a current-version BrowserFirst job in terminal IO_UNCERTAIN with its original retained in the primary private R2 node, exact original SHA, and 16MiB reservation. Unsupported, corrupt/incomplete checksums, fences, abandoned intents, archived/deleted scope and foreign/expired owner sessions are rejected. No arbitrary object keys or recipe changes.

The owner first inspects the existing read-only processing review and confirms one recovery attempt. The API uses same-origin authenticated owner context; its immutable D1 command is unique by processing job, with expected terminal epoch and session audit. No client-generated lease or transition IDs. Exact replay is scoped to the same current job/epoch/owner and never dispatches again. The one-shot advances to epoch+1 even after the ordinary retry cap. Ordinary queue/pending/claim exclude recovery leases; expiry settles the exact dedicated lease terminal at the same epoch without another attempt or reserve release. No bulk endpoint.

The original and occupied fixed slots are read only; SHA, source header/orientation, MIME, size, privacy and actual decode are checked. Existing valid derivatives are reused; the runner creates only absent immutable derivative keys and verifies readback. No overwrite, abandon, fence, delete or original replacement. The D1 transaction publishes both derivative references, exact used bytes/reservation and audit only when both outputs are verified, lease and current head remain valid. A failed or expired attempt retains all existing data and held reservation. Owner authorization survives an interrupted HTTP response; enabled owner and exact current head/node/lease are rechecked before external writes and finalization.

## Release

Migration 0079 must be adopted only through the documented production schema-adoption process, independently approved, with verified before/after hashes, bookmark, local rehearsal, unchanged historical rows, FK check and ledger receipt. Do not fabricate adoption evidence. Initial deployment must keep PROCESSING_RECOVERY_ENABLED=false and release gate verifies that binding. A subsequent independently approved pilot release must change the checked release gate explicitly and specify one exact job UUID in PROCESSING_RECOVERY_PILOT_JOB_ID; runtime refuses production enable without it. Inspect owner/guest results and exact original/thumbnail SHA and reservation before considering further authorization. Disable recovery afterward and retain schema, audit, queue and expiry guards. Never restore older D1 snapshots after concurrent writes.

The public release record for 0079 carries a SHA-256 commitment to the actual captured Time Travel bookmark, not the raw bookmark. The raw bookmark, complete SQL exports and restore/adoption proof remain in an access-restricted private backup; verify the public commitment against that evidence before release. The gate requires the exact 0079 commitment plus the private-storage marker and rejects a raw bookmark for this adoption, while preserving the existing schema-chain, migration-file, parity, FK and ledger checks. Legacy entries retain their original validation rules.

## Local verification

- pnpm typecheck
- pnpm --filter @kino-pic/worker build
- pnpm --filter @kino-pic/worker exec node tests/browser-processing-native.mjs
- pnpm exec vitest run --config vitest.processing-recipes.config.ts --maxWorkers=1
- node --test tools/check-production-release.test.mjs

These tests use disposable local D1, R2 and Miniflare Images; they do not imply hosted service acceptance or actual production recovery.
