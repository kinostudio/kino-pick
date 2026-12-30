import assert from 'node:assert/strict';
import test from 'node:test';
import { validateSchemaAdoptions } from './production-schema-adoptions.mjs';

const base = 'a'.repeat(64);
const after = 'b'.repeat(64);
const file = 'c'.repeat(64);
const names = Array.from({ length: 67 }, (_, i) =>
  i === 66
    ? '0067_delivery_zip_tickets.sql'
    : String(i + 1).padStart(4, '0') + '_m.sql',
);
const adoption = {
  name: '0068_album_retention_settings.sql',
  sha256: file,
  databaseId: '65d2286e-f2ac-4ad2-90e2-4b31e2f24251',
  schemaSha256Before: base,
  schemaSha256After: after,
  productSchemaObjectCountAfter: 1209,
  localRehearsalSchemaSha256After: after,
  timeTravelBookmarkBefore: 'bookmark',
  preExistingTableDataUnchanged: true,
  foreignKeyViolations: 0,
  ledgerRecorded: true,
};
const record = (adoptions) => ({
  schemaVersion: 1,
  baseline: {
    migrationCount: 67,
    lastMigration: '0067_delivery_zip_tickets.sql',
    productSchemaSha256: base,
  },
  adoptions,
});
const local = (extra = []) => ({
  names: [...names, ...extra],
  fileSha256: { '0068_album_retention_settings.sql': file },
  baselineSchemaSha256: base,
});

test('baseline with no adoptions keeps the cutover schema', () => {
  const result = validateSchemaAdoptions(record([]), local());
  assert.equal(result.expectedMigrationCount, 67);
  assert.equal(result.expectedSchemaSha256, base);
});

test('a recorded adoption moves the expected schema forward', () => {
  const result = validateSchemaAdoptions(
    record([adoption]),
    local(['0068_album_retention_settings.sql']),
  );
  assert.equal(result.expectedMigrationCount, 68);
  assert.equal(result.expectedSchemaSha256, after);
});

test('rejects unrecorded, tampered or evidence-less migrations', () => {
  const extra = ['0068_album_retention_settings.sql'];
  assert.throws(() => validateSchemaAdoptions(record([]), local(extra)), {
    message: 'ADOPTION_UNRECORDED_MIGRATION',
  });
  assert.throws(
    () =>
      validateSchemaAdoptions(
        record([{ ...adoption, sha256: 'd'.repeat(64) }]),
        local(extra),
      ),
    { message: 'ADOPTION_FILE_HASH' },
  );
  assert.throws(
    () =>
      validateSchemaAdoptions(
        record([{ ...adoption, schemaSha256Before: 'e'.repeat(64) }]),
        local(extra),
      ),
    { message: 'ADOPTION_SCHEMA_CHAIN' },
  );
  for (const field of [
    'timeTravelBookmarkBefore',
    'preExistingTableDataUnchanged',
    'ledgerRecorded',
  ])
    assert.throws(
      () =>
        validateSchemaAdoptions(
          record([{ ...adoption, [field]: undefined }]),
          local(extra),
        ),
      { message: 'ADOPTION_EVIDENCE' },
    );
  assert.throws(
    () =>
      validateSchemaAdoptions(
        record([{ ...adoption, localRehearsalSchemaSha256After: base }]),
        local(extra),
      ),
    { message: 'ADOPTION_EVIDENCE' },
  );
  assert.throws(
    () =>
      validateSchemaAdoptions(record([adoption]), {
        ...local(extra),
        baselineSchemaSha256: 'f'.repeat(64),
      }),
    { message: 'ADOPTION_RECORD' },
  );
});

test('0079 requires a private bookmark commitment and never a public raw bookmark', () => {
  const extra = Array.from({ length: 12 }, (_, i) =>
    i === 11
      ? '0079_processing_recovery.sql'
      : String(i + 68).padStart(4, '0') + '_m.sql',
  );
  const adopted = extra.map((name, i) => ({
    ...adoption,
    name,
    schemaSha256Before: i === 0 ? base : String(i).padStart(64, '0'),
    schemaSha256After: String(i + 1).padStart(64, '0'),
    localRehearsalSchemaSha256After: String(i + 1).padStart(64, '0'),
  }));
  const privateEvidence = {
    ...adopted.at(-1),
    timeTravelBookmarkBefore: undefined,
    timeTravelBookmarkSha256Before: 'e'.repeat(64),
    bookmarkStoredPrivately: true,
  };
  const localInputs = {
    ...local(extra),
    fileSha256: Object.fromEntries(extra.map((name) => [name, file])),
  };
  const verify = (last) =>
    validateSchemaAdoptions(
      record([...adopted.slice(0, -1), last]),
      localInputs,
    );
  assert.equal(verify(privateEvidence).expectedMigrationCount, 79);
  for (const bad of [
    { timeTravelBookmarkSha256Before: undefined },
    { timeTravelBookmarkSha256Before: 'not-a-hash' },
    { bookmarkStoredPrivately: false },
    { bookmarkStoredPrivately: undefined },
    { timeTravelBookmarkBefore: 'raw-bookmark-must-not-be-public' },
    { ledgerRecorded: false },
  ])
    assert.throws(() => verify({ ...privateEvidence, ...bad }), {
      message: 'ADOPTION_EVIDENCE',
    });
  assert.throws(() => verify(adopted.at(-1)), { message: 'ADOPTION_EVIDENCE' });
  // Legacy adoption rules remain distinct: commitment-only evidence is not accepted there.
  assert.throws(
    () =>
      validateSchemaAdoptions(
        record([
          {
            ...adoption,
            timeTravelBookmarkBefore: undefined,
            timeTravelBookmarkSha256Before: 'e'.repeat(64),
            bookmarkStoredPrivately: true,
          },
        ]),
        local(['0068_album_retention_settings.sql']),
      ),
    { message: 'ADOPTION_EVIDENCE' },
  );
});
