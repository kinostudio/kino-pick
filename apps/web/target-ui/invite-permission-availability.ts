import type { z } from 'zod';
import type { inviteCapabilitiesSchema } from '../../../packages/contracts/src/invites';
import type {
  GuestPermission,
  guestPermissionsSchema,
} from '../../../packages/contracts/src/guest-access';
type Capabilities = z.infer<typeof inviteCapabilitiesSchema>;
const feature: Partial<Record<GuestPermission, keyof Capabilities>> = {
  can_download_preview: 'downloadsEnabled',
  can_download_original: 'downloadsEnabled',
  can_rate: 'feedbackEnabled',
  can_favorite: 'feedbackEnabled',
  can_tag: 'tagsEnabled',
  can_annotate: 'annotationsEnabled',
  can_comment: 'commentsEnabled',
  can_view_own_history: 'historyEnabled',
  can_compare_versions: 'versionComparisonEnabled',
};
export function supplementalInvitePermissionAvailable(
  capability: Capabilities | null,
  permission: GuestPermission,
): boolean {
  const key = feature[permission];
  return key === undefined || capability?.[key] === true;
}

/** Older scoped servers admit only the original three independently granted rights. */
export function scopedInvitePermissionAvailable(
  capability: Capabilities | null,
  permission: string,
): boolean {
  const scope = capability?.validationScope;
  return (
    !scope ||
    (scope.permissionNames ?? ['can_view', 'can_select', 'can_submit']).some(
      (name) => name === permission,
    )
  );
}

export const advancedInvitePermissionNames = [
  'can_rate',
  'can_favorite',
  'can_tag',
  'can_annotate',
  'can_comment',
  'can_view_own_history',
  'can_compare_versions',
] as const satisfies readonly GuestPermission[];

/** Defaults for a new invitation form only; persisted grants stay unchanged. */
export function initialInvitePermissions(
  capability: Capabilities | null,
): z.infer<typeof guestPermissionsSchema> {
  const permissions: z.infer<typeof guestPermissionsSchema> = {
    can_view: true,
    can_download_preview: false,
    can_download_original: false,
    can_select: false,
    can_rate: false,
    can_favorite: false,
    can_tag: false,
    can_annotate: false,
    can_comment: false,
    can_submit: false,
    can_view_own_history: false,
    can_compare_versions: false,
  };
  for (const permission of advancedInvitePermissionNames) {
    permissions[permission] =
      scopedInvitePermissionAvailable(capability, permission) &&
      supplementalInvitePermissionAvailable(capability, permission);
  }
  return permissions;
}
