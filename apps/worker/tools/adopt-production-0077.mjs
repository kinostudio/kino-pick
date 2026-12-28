// Adopt the additive short-link migration on the explicitly approved live B database.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  restoreProductionExport,
  summarizeProductionDatabase,
} from './rehearse-production-copy.mjs';

const NAME = '0077_content_link_ids.sql';
const ACCOUNT = 'd3e930465c0df7e89b35de3ca65ea36a';
const DATABASE = '65d2286e-f2ac-4ad2-90e2-4b31e2f24251';
const root = new URL('../../../', import.meta.url);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dir = new URL(
  '../.local/content-links-0077-' + stamp + '/',
  import.meta.url,
);
const manifestUrl = new URL(
  'docs/releases/production-schema-adoptions.json',
  root,
);
const migration = await readFile(
  new URL('apps/worker/migrations/' + NAME, root),
);
const hash = (data) => createHash('sha256').update(data).digest('hex');
const manifest = JSON.parse(await readFile(manifestUrl, 'utf8'));
const last = manifest.adoptions.at(-1);
assert.equal(last.name, '0076_batch_uploads.sql', 'UNEXPECTED_BASELINE');
assert.equal(last.databaseId, DATABASE, 'UNEXPECTED_DATABASE');

function coverage(db, exact) {
  const result = {};
  for (const [kind, table] of [
    ['album', 'albums'],
    ['photo', 'photos'],
  ]) {
    const total = db.prepare('SELECT count(*) n FROM ' + table).get().n;
    const mapped = db
      .prepare('SELECT count(*) n FROM content_link_ids WHERE kind=?')
      .get(kind).n;
    const missing = db
      .prepare(
        'SELECT count(*) n FROM ' +
          table +
          ' r LEFT JOIN content_link_ids l ON l.kind=? AND l.resource_id=r.id WHERE l.id IS NULL',
      )
      .get(kind).n;
    assert.equal(missing, 0, 'MISSING_' + kind);
    if (exact) assert.equal(mapped, total, 'MAPPING_COUNT_' + kind);
    result[kind] = { total, mapped, missing };
  }
  return result;
}

function rehearse(source) {
  const db = restoreProductionExport(source).db;
  const before = summarizeProductionDatabase(db);
  assert.equal(
    before.productSchemaSha256,
    last.schemaSha256After,
    'LIVE_SCHEMA',
  );
  assert.equal(db.prepare('SELECT count(*) n FROM d1_migrations').get().n, 76);
  assert.equal(
    db.prepare('SELECT name FROM d1_migrations ORDER BY id DESC').get().name,
    last.name,
  );
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.exec('BEGIN;' + migration.toString('utf8') + ';COMMIT;');
  const after = summarizeProductionDatabase(db);
  for (const [table, digest] of Object.entries(before.tableHashes))
    assert.deepEqual(
      after.tableHashes[table],
      digest,
      'TABLE_CHANGED_' + table,
    );
  const mappings = coverage(db, true);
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
    mappings,
  };
}

if (process.argv[2] === '--rehearse') {
  console.log(rehearse(await readFile(process.argv[3], 'utf8')));
  process.exit(0);
}
assert.equal(process.argv[2], '--apply', 'Explicit --apply required');
assert.ok(
  process.env.XDG_CONFIG_HOME?.endsWith('wrangler-b-20261216'),
  'EXPECTED_ISOLATED_B_LOGIN',
);

const cli = fileURLToPath(
  new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url),
);
await mkdir(new URL('only-0077/', dir), { recursive: true });
await writeFile(new URL('only-0077/' + NAME, dir), migration);
const config = fileURLToPath(new URL('live.config.json', dir));
await writeFile(
  config,
  JSON.stringify({
    name: 'kino-pick-live-migration-77',
    account_id: ACCOUNT,
    d1_databases: [
      {
        binding: 'DB',
        database_name: 'kino-pick-production-live',
        database_id: DATABASE,
        migrations_dir: fileURLToPath(new URL('only-0077/', dir)),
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
const backup = await readFile(file('before.sql'));
const proof = rehearse(backup.toString('utf8'));
await writeFile(
  file('rehearsal.json'),
  JSON.stringify({ ...proof, backupSha256: hash(backup) }, null, 2),
);
console.log('BACKUP_AND_REHEARSAL_PASS', proof);
const bookmark = JSON.parse(
  await wrangler(['d1', 'time-travel', 'info', 'DB', '--json'], 'bookmark.log'),
).bookmark;
assert.ok(typeof bookmark === 'string' && bookmark.length > 0);
await wrangler(['d1', 'migrations', 'apply', 'DB', '--remote'], 'apply.log');
console.log('MIGRATION_APPLIED_VERIFYING');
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
assert.equal(after.prepare('SELECT count(*) n FROM d1_migrations').get().n, 77);
assert.equal(
  after.prepare('SELECT name FROM d1_migrations ORDER BY id DESC').get().name,
  NAME,
);
const liveMappings = coverage(after, false);
assert.deepEqual(after.prepare('PRAGMA foreign_key_check').all(), []);
after.close();
manifest.adoptions.push({
  name: NAME,
  sha256: hash(migration),
  databaseId: DATABASE,
  approvedBy:
    'Explicit user approval 2026-12-28 13:44 Asia/Taipei (Sentinel_3a3694220eb08191868f95a08ead38f3)',
  appliedAt: new Date().toISOString(),
  schemaSha256Before: proof.schemaSha256Before,
  schemaSha256After: proof.schemaSha256After,
  productSchemaObjectCountAfter: proof.productSchemaObjectCountAfter,
  localRehearsalSchemaSha256After: proof.schemaSha256After,
  timeTravelBookmarkBefore: bookmark,
  preExistingTableDataUnchanged: true,
  dataParityMethod:
    'Fresh live export rehearsed: every pre-existing product table hash unchanged, exactly one locator per album/photo, no missing mappings, FK 0. Live exports may include concurrent traffic and are not claimed row-identical.',
  foreignKeyViolations: 0,
  ledgerRecorded: true,
  backupSha256: hash(backup),
  rehearsalMappings: proof.mappings,
  liveMappings,
});
await writeFile(manifestUrl, JSON.stringify(manifest, null, 2) + '\n');
console.log('VERIFIED_LIVE_SCHEMA_77', proof, liveMappings);
