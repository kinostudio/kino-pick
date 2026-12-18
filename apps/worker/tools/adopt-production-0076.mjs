// Adopt 0076 on the live B database with the evidence production-schema-adoptions requires.
// `--rehearse <export.sql>` only checks a restored copy. Without it: fresh export,
// rehearsal on that export, Time Travel bookmark, apply, verify, record.
// Wrangler must already be logged in to account B (isolated XDG_CONFIG_HOME).
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  restoreProductionExport,
  summarizeProductionDatabase,
} from './rehearse-production-copy.mjs';

const NAME = '0076_batch_uploads.sql';
const ACCOUNT = 'd3e930465c0df7e89b35de3ca65ea36a';
const DATABASE = '65d2286e-f2ac-4ad2-90e2-4b31e2f24251';
const root = new URL('../../../', import.meta.url);
const dir = new URL('../.local/batch-uploads-0076/', import.meta.url);
const manifestUrl = new URL(
  'docs/releases/production-schema-adoptions.json',
  root,
);
const migration = await readFile(
  new URL('apps/worker/migrations/' + NAME, root),
);
const sha256 = createHash('sha256').update(migration).digest('hex');
const manifest = JSON.parse(await readFile(manifestUrl, 'utf8'));
const last = manifest.adoptions.at(-1);
assert.notEqual(last.name, NAME, 'ALREADY_ADOPTED');

function rehearse(source) {
  const db = restoreProductionExport(source).db;
  const triggers = () =>
    Number(
      db
        .prepare("SELECT count(*) n FROM sqlite_schema WHERE type='trigger'")
        .get().n,
    );
  const triggersBefore = triggers();
  const before = summarizeProductionDatabase(db);
  assert.equal(
    before.productSchemaSha256,
    last.schemaSha256After,
    'LIVE_SCHEMA',
  );
  db.exec('BEGIN;' + migration.toString('utf8') + ';COMMIT;');
  const after = summarizeProductionDatabase(db);
  for (const [table, hash] of Object.entries(before.tableHashes))
    assert.deepEqual(after.tableHashes[table], hash, 'TABLE_CHANGED_' + table);
  // Adds one empty table; the six recreated triggers keep the count, new ones only add.
  assert.equal(db.prepare('SELECT count(*) n FROM upload_batches').get().n, 0);
  const triggersAfter = triggers();
  assert.ok(triggersAfter > triggersBefore, 'TRIGGERS_LOST');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const objects = db
    .prepare(
      "SELECT count(*) n FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name<>'d1_migrations' AND tbl_name NOT LIKE '_cf_%'",
    )
    .get().n;
  db.close();
  return {
    schemaSha256Before: before.productSchemaSha256,
    schemaSha256After: after.productSchemaSha256,
    productSchemaObjectCountAfter: Number(objects),
    triggersBefore,
    triggersAfter,
  };
}

if (process.argv[2] === '--rehearse') {
  console.log(rehearse(await readFile(process.argv[3], 'utf8')));
  process.exit(0);
}

const cli = fileURLToPath(
  new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url),
);
await mkdir(new URL('only-0076/', dir), { recursive: true });
await writeFile(new URL('only-0076/' + NAME, dir), migration);
const config = fileURLToPath(new URL('live.config.json', dir));
await writeFile(
  config,
  JSON.stringify({
    name: 'kino-pick-live-migration-76',
    account_id: ACCOUNT,
    d1_databases: [
      {
        binding: 'DB',
        database_name: 'kino-pick-production-live',
        database_id: DATABASE,
        migrations_dir: fileURLToPath(new URL('only-0076/', dir)),
      },
    ],
  }),
);
async function wrangler(args, log) {
  const r = spawnSync(process.execPath, [cli, ...args, '--config', config], {
    encoding: 'utf8',
    env: process.env,
  });
  await writeFile(new URL(log, dir), r.stdout + '\n' + r.stderr);
  assert.equal(r.status, 0, 'WRANGLER_FAILED_' + log);
  return r.stdout;
}
const file = (name) => fileURLToPath(new URL(name, dir));

await wrangler(
  ['d1', 'export', 'DB', '--remote', '--output', file('before.sql')],
  'before-export.log',
);
const proof = rehearse(await readFile(file('before.sql'), 'utf8'));
const bookmark = JSON.parse(
  await wrangler(['d1', 'time-travel', 'info', 'DB', '--json'], 'bookmark.log'),
).bookmark;
assert.ok(typeof bookmark === 'string' && bookmark.length > 0);
await wrangler(['d1', 'migrations', 'apply', 'DB', '--remote'], 'apply.log');
await wrangler(
  ['d1', 'export', 'DB', '--remote', '--output', file('after.sql')],
  'after-export.log',
);
const after = restoreProductionExport(
  await readFile(file('after.sql'), 'utf8'),
).db;
assert.equal(
  summarizeProductionDatabase(after).productSchemaSha256,
  proof.schemaSha256After,
  'LIVE_SCHEMA_AFTER',
);
assert.equal(after.prepare('SELECT count(*) n FROM d1_migrations').get().n, 76);
assert.equal(
  after.prepare('SELECT name FROM d1_migrations ORDER BY id DESC').get().name,
  NAME,
);
assert.deepEqual(after.prepare('PRAGMA foreign_key_check').all(), []);
after.close();
manifest.adoptions.push({
  name: NAME,
  sha256,
  databaseId: DATABASE,
  approvedBy: 'user explicit 0076 production migration approval 2026-12-18',
  appliedAt: new Date().toISOString(),
  schemaSha256Before: proof.schemaSha256Before,
  schemaSha256After: proof.schemaSha256After,
  productSchemaObjectCountAfter: proof.productSchemaObjectCountAfter,
  localRehearsalSchemaSha256After: proof.schemaSha256After,
  timeTravelBookmarkBefore: bookmark,
  preExistingTableDataUnchanged: true,
  dataParityMethod:
    'Rehearsed on the fresh pre-apply live export: every pre-existing table hash unchanged, new upload_batches table empty, no trigger lost, FK 0. Live exports include concurrent traffic and are not claimed row-identical.',
  foreignKeyViolations: 0,
  ledgerRecorded: true,
});
await writeFile(manifestUrl, JSON.stringify(manifest, null, 2) + '\n');
console.log('VERIFIED_LIVE_SCHEMA_76', proof);
