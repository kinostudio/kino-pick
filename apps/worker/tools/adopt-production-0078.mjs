// Adopt the additive invite pick bounds migration on the explicitly approved live B database.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  restoreProductionExport,
  summarizeProductionDatabase,
} from './rehearse-production-copy.mjs';

const NAME = '0078_invite_pick_bounds.sql';
const ACCOUNT = 'd3e930465c0df7e89b35de3ca65ea36a';
const DATABASE = '65d2286e-f2ac-4ad2-90e2-4b31e2f24251';
const root = new URL('../../../', import.meta.url);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dir = new URL(
  '../.local/invite-pick-bounds-0078-' + stamp + '/',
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
assert.equal(last.name, '0077_content_link_ids.sql', 'UNEXPECTED_BASELINE');
assert.equal(last.databaseId, DATABASE, 'UNEXPECTED_DATABASE');

function coverage(db) {
  const total = db
    .prepare('SELECT count(*) n FROM guest_invite_albums')
    .get().n;
  const covered = db
    .prepare('SELECT count(*) n FROM invite_pick_bounds')
    .get().n;
  assert.equal(covered, total, 'INVITE_SCOPE_COVERAGE');
  const mismatches = db
    .prepare(
      `
    SELECT count(*) n FROM guest_invite_albums ia
    JOIN effective_selection_policy p ON p.album_id=ia.album_id AND p.workspace_id=ia.workspace_id AND p.project_id=ia.project_id
    LEFT JOIN invite_creation_commands c ON c.invite_id=ia.invite_id
    LEFT JOIN invite_pick_bounds b ON b.invite_id=ia.invite_id AND b.album_id=ia.album_id
    WHERE json_type(c.payload_json,'$.pickRange') IS NULL AND (b.invite_id IS NULL OR b.minimum IS NOT p.minimum OR b.maximum IS NOT p.maximum)
  `,
    )
    .get().n;
  assert.equal(mismatches, 0, 'LEGACY_POLICY_CHANGED');
  return { total, covered, mismatches };
}
function rehearse(source) {
  const db = restoreProductionExport(source).db;
  const before = summarizeProductionDatabase(db);
  assert.equal(
    before.productSchemaSha256,
    last.schemaSha256After,
    'LIVE_SCHEMA',
  );
  assert.equal(db.prepare('SELECT count(*) n FROM d1_migrations').get().n, 77);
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
  const mappings = coverage(db);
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
await mkdir(new URL('only-0078/', dir), { recursive: true });
await writeFile(new URL('only-0078/' + NAME, dir), migration);
const config = fileURLToPath(new URL('live.config.json', dir));
await writeFile(
  config,
  JSON.stringify({
    name: 'kino-pick-live-migration-78',
    account_id: ACCOUNT,
    d1_databases: [
      {
        binding: 'DB',
        database_name: 'kino-pick-production-live',
        database_id: DATABASE,
        migrations_dir: fileURLToPath(new URL('only-0078/', dir)),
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
assert.equal(after.prepare('SELECT count(*) n FROM d1_migrations').get().n, 78);
assert.equal(
  after.prepare('SELECT name FROM d1_migrations ORDER BY id DESC').get().name,
  NAME,
);
const liveBounds = coverage(after);
assert.deepEqual(after.prepare('PRAGMA foreign_key_check').all(), []);
after.close();
manifest.adoptions.push({
  name: NAME,
  sha256: hash(migration),
  databaseId: DATABASE,
  approvedBy:
    'Explicit user approval 2026-12-29 01:18 Asia/Taipei (Sentinel_7f1fc45b08408191bfe5fe964c83231b)',
  appliedAt: new Date().toISOString(),
  schemaSha256Before: proof.schemaSha256Before,
  schemaSha256After: proof.schemaSha256After,
  productSchemaObjectCountAfter: proof.productSchemaObjectCountAfter,
  localRehearsalSchemaSha256After: proof.schemaSha256After,
  timeTravelBookmarkBefore: bookmark,
  preExistingTableDataUnchanged: true,
  dataParityMethod:
    'Fresh live export rehearsed: every pre-existing product table hash unchanged, all existing invitation/album scopes covered and every inherited policy unchanged, FK 0. Live exports may include concurrent traffic and are not claimed row-identical.',
  foreignKeyViolations: 0,
  ledgerRecorded: true,
  backupSha256: hash(backup),
  rehearsalBounds: proof.mappings,
  liveBounds,
});
await writeFile(manifestUrl, JSON.stringify(manifest, null, 2) + '\n');
console.log('VERIFIED_LIVE_SCHEMA_78', proof, liveBounds);
