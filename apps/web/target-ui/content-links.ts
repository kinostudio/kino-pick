import { albumSchema } from '../../../packages/contracts/src/projects';
import { contentLinkCode } from '../../../packages/contracts/src/content-links';
import { z } from 'zod';

export const resolvedLinkSchema = z
  .object({
    projectId: z.uuid(),
    albumId: z.uuid(),
    photoId: z.uuid().nullable(),
    albumLinkId: z.number().int().positive().safe(),
    photoLinkId: z.number().int().positive().safe().nullable(),
    album: albumSchema.optional(),
  })
  .strict();
export type ResolvedLink = z.infer<typeof resolvedLinkSchema>;

export function ownerAlbumPath(linkId: number) {
  return '/a/' + contentLinkCode(linkId);
}
export function ownerPhotoPath(linkId: number) {
  return '/p/' + contentLinkCode(linkId);
}
export function guestAlbumPath(linkId: number) {
  return '/s/' + contentLinkCode(linkId);
}
export function guestPhotoPath(linkId: number) {
  return '/s/p/' + contentLinkCode(linkId);
}

export function currentContentLink(): ResolvedLink | null {
  const state = window.history.state;
  if (!state || state.kinoLinkPath !== window.location.pathname) return null;
  const parsed = resolvedLinkSchema.safeParse(state.kinoContentLink);
  return parsed.success ? parsed.data : null;
}

export function currentAlbumId(): string | null {
  return (
    currentContentLink()?.albumId ??
    new URLSearchParams(window.location.search).get('albumId')
  );
}
export function currentPhotoId(): string | null {
  return (
    currentContentLink()?.photoId ??
    new URLSearchParams(window.location.search).get('photoId')
  );
}

export function writeContentLink(
  path: string,
  link: ResolvedLink,
  push: boolean,
  flags: Record<string, unknown> = {},
) {
  const state = { ...flags, kinoContentLink: link, kinoLinkPath: path };
  if (push) window.history.pushState(state, '', path);
  else window.history.replaceState(state, '', path);
}
