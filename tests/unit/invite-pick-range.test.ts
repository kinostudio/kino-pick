import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createInviteSchema } from '../../packages/contracts/src/invites';
import { decodeGuestPermissions } from '../../packages/contracts/src/guest-access';
import { guestEffectiveSelectionPolicySchema } from '../../packages/contracts/src/project-selection-policy';

const id = '00000000-0000-4000-8000-000000000011';
const make = (minimum: number, maximum: number, mask: number) => ({
  requestId: id,
  albumIds: [id],
  accessMode: 'link_only',
  expiresAt: '2028-01-01T12:00:00Z',
  permissions: decodeGuestPermissions(mask),
  maxUses: null,
  pickRange: { minimum, maximum },
});

describe('single-album pick limits', () => {
  it('0/0 never grants pick or submit, and accepts unrelated permissions', () => {
    expect(createInviteSchema.safeParse(make(0, 0, 1 | 16)).success).toBe(true);
    for (const mask of [1 | 8, 1 | 512, 1 | 520])
      expect(createInviteSchema.safeParse(make(0, 0, mask)).success).toBe(
        false,
      );
  });
  it('keeps the grants and range local to this invite', () => {
    const positive = make(1, 3, 521);
    expect(createInviteSchema.safeParse(positive).success).toBe(true);
    expect(
      createInviteSchema.safeParse({
        ...positive,
        albumIds: [id, '00000000-0000-4000-8000-000000000022'],
      }).success,
    ).toBe(false);
    for (const [min, max] of [
      [0, 2],
      [2, 0],
      [2, 1],
      [-1, 2],
      [1, 1.5],
      [1, 100001],
    ] as const)
      expect(createInviteSchema.safeParse(make(min, max, 521)).success).toBe(
        false,
      );
    expect(
      guestEffectiveSelectionPolicySchema.safeParse({
        minimum: 1,
        maximum: 3,
        mode: 'private',
        source: 'invite',
        revision: 0,
        albumRevision: 0,
        projectRevision: 0,
      }).success,
    ).toBe(true);
  });

  it('enforces min/max atomically and keeps older links on their existing settings', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`
        CREATE TABLE guest_invite_albums(invite_id TEXT,album_id TEXT,workspace_id TEXT,project_id TEXT, PRIMARY KEY(invite_id,album_id));
        CREATE TABLE effective_selection_policy(album_id TEXT PRIMARY KEY,workspace_id TEXT,project_id TEXT,minimum INTEGER,maximum INTEGER);
        CREATE TABLE invite_creation_commands(invite_id TEXT UNIQUE,payload_json TEXT);
        CREATE TABLE guest_selection_state(invite_id TEXT,guest_id TEXT,album_id TEXT,photo_id TEXT,PRIMARY KEY(invite_id,guest_id,album_id,photo_id));
        CREATE TABLE selection_policy_configuration_commands(key TEXT);
        CREATE TRIGGER selection_policy_configuration_command_guard BEFORE INSERT ON selection_policy_configuration_commands BEGIN SELECT 1; END;
        CREATE TABLE guest_selection_submissions(invite_id TEXT,guest_id TEXT,album_id TEXT);
        CREATE TRIGGER guest_selection_state_limit_guard BEFORE INSERT ON guest_selection_state BEGIN SELECT 1; END;
        CREATE TRIGGER guest_selection_submission_bounds_guard AFTER INSERT ON guest_selection_submissions BEGIN SELECT 1; END;
        INSERT INTO effective_selection_policy VALUES('a','w','p',1,1);
        INSERT INTO guest_invite_albums VALUES('old','a','w','p'),('new','a','w','p'),('off','a','w','p');
        INSERT INTO invite_creation_commands VALUES('old','{}');
      `);
      db.exec(
        readFileSync(
          'apps/worker/migrations/0078_invite_pick_bounds.sql',
          'utf8',
        ),
      );
      const issue = (id: string, min: number, max: number, mask: number) =>
        db.prepare('INSERT INTO invite_creation_commands VALUES(?,?)').run(
          id,
          JSON.stringify({
            albumIds: ['a'],
            pickRange: { minimum: min, maximum: max },
            permissionsMask: mask,
          }),
        );
      issue('new', 2, 3, 521);
      issue('off', 0, 0, 1);
      expect(() => issue('forged', 0, 0, 521)).toThrow('INVALID_INVITE_SCOPE');
      const pick = (id: string, n: number) =>
        db
          .prepare("INSERT INTO guest_selection_state VALUES(?,'g','a',?)")
          .run(id, String(n));
      const submit = (id: string) =>
        db
          .prepare("INSERT INTO guest_selection_submissions VALUES(?,'g','a')")
          .run(id);
      expect(() => pick('off', 1)).toThrow('SELECTION_LIMIT_REACHED');
      pick('old', 1);
      expect(() => pick('old', 2)).toThrow('SELECTION_LIMIT_REACHED');
      submit('old');
      pick('new', 1);
      expect(() => submit('new')).toThrow('SELECTION_MINIMUM_NOT_MET');
      pick('new', 2);
      submit('new');
      pick('new', 3);
      expect(() => pick('new', 4)).toThrow('SELECTION_LIMIT_REACHED');
      db.exec('UPDATE effective_selection_policy SET maximum=5');
      pick('old', 2);
      expect(() => pick('new', 4)).toThrow('SELECTION_LIMIT_REACHED');
    } finally {
      db.close();
    }
  });
});
