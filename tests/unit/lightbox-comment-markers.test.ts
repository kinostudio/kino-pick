import { describe, expect, it } from 'vitest';
import {
  linkedGuestCommentMarkers,
  linkedOwnerCommentMarkers,
  type GuestMarkerAnnotations,
  type GuestMarkerComments,
  type OwnerMarkerAnnotations,
  type OwnerMarkerComments,
} from '../../apps/web/target-ui/lightbox-comment-markers';

const scope = {
  guestId: 'guest-a',
  photoId: 'photo-a',
  versionId: 'version-a',
};
const annotation = {
  ...scope,
  annotationId: 'annotation-a',
  commentId: 'comment-a',
  state: 'open',
  revision: 1,
  style: { color: 'amber' },
  authorLabel: '訪客',
  authorType: 'guest',
  isMine: true,
  processing: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  geometry: {
    type: 'point',
    coordinateSpace: 'normalized_1e6',
    x: 250000,
    y: 750000,
  },
} as GuestMarkerAnnotations['items'][number];
const comment = {
  ...scope,
  commentId: 'comment-a',
  state: 'open',
  body: '請看這裡',
  revision: 1,
  authorLabel: '訪客',
  authorType: 'guest',
  isMine: true,
  parentCommentId: null,
  processing: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
} as GuestMarkerComments['items'][number];
const annotations = { ...scope, items: [annotation] };
const comments = { ...scope, items: [comment] };

describe('linked guest lightbox markers', () => {
  it('projects a real linked comment using normalized image coordinates', () => {
    expect(
      linkedGuestCommentMarkers(annotations, comments, 'photo-a', 'version-a'),
    ).toEqual([
      {
        annotationId: 'annotation-a',
        commentId: 'comment-a',
        number: 1,
        x: 0.25,
        y: 0.75,
      },
    ]);
  });
  it('clears markers on guest identity, photo, and version changes', () => {
    expect(
      linkedGuestCommentMarkers(
        annotations,
        { ...comments, guestId: 'guest-b' },
        'photo-a',
        'version-a',
      ),
    ).toEqual([]);
    expect(
      linkedGuestCommentMarkers(annotations, comments, 'photo-b', 'version-a'),
    ).toEqual([]);
    expect(
      linkedGuestCommentMarkers(annotations, comments, 'photo-a', 'version-b'),
    ).toEqual([]);
    expect(
      linkedGuestCommentMarkers(
        { ...annotations, photoId: 'photo-b' },
        comments,
        'photo-a',
        'version-a',
      ),
    ).toEqual([]);
  });
  it('does not manufacture links, include deleted/resolved comments, or mix items from another version', () => {
    expect(
      linkedGuestCommentMarkers(
        { ...annotations, items: [{ ...annotation, commentId: null }] },
        comments,
        'photo-a',
        'version-a',
      ),
    ).toEqual([]);
    expect(
      linkedGuestCommentMarkers(
        annotations,
        { ...comments, items: [{ ...comment, state: 'resolved' }] },
        'photo-a',
        'version-a',
      ),
    ).toEqual([]);
    expect(
      linkedGuestCommentMarkers(
        { ...annotations, items: [{ ...annotation, versionId: 'version-b' }] },
        comments,
        'photo-a',
        'version-a',
      ),
    ).toEqual([]);
  });
  it('centres rectangular marks on their actual image coordinates', () => {
    const rectangle = {
      ...annotation,
      geometry: {
        type: 'rectangle' as const,
        coordinateSpace: 'normalized_1e6' as const,
        x: 100000,
        y: 200000,
        width: 200000,
        height: 400000,
      },
    };
    expect(
      linkedGuestCommentMarkers(
        { ...annotations, items: [rectangle] },
        comments,
        'photo-a',
        'version-a',
      )[0],
    ).toMatchObject({ x: 0.2, y: 0.4 });
  });
});

describe('linked owner lightbox markers', () => {
  const ownerScope = {
    actorId: 'owner-a',
    inviteId: 'invite-a',
    photoId: 'photo-a',
    versionId: 'version-a',
  };
  const ownerAnnotation = {
    ...annotation,
    authorGuestId: 'guest-a',
    canEdit: false,
    processing: {
      state: 'open',
      revision: 0,
      annotationRevision: null,
      contentRevision: null,
      updatedAt: null,
      stale: false,
    },
  } as OwnerMarkerAnnotations['items'][number];
  const ownerComment = {
    ...comment,
    canEdit: false,
  } as OwnerMarkerComments['items'][number];
  const ownerAnnotations = { ...ownerScope, items: [ownerAnnotation] };
  const ownerComments = { ...ownerScope, items: [ownerComment] };
  it('requires the same owner, explicitly selected invite, and image version', () => {
    expect(
      linkedOwnerCommentMarkers(
        ownerAnnotations,
        ownerComments,
        'photo-a',
        'version-a',
      ),
    ).toHaveLength(1);
    expect(
      linkedOwnerCommentMarkers(
        ownerAnnotations,
        { ...ownerComments, inviteId: 'invite-b' },
        'photo-a',
        'version-a',
      ),
    ).toEqual([]);
    expect(
      linkedOwnerCommentMarkers(
        ownerAnnotations,
        { ...ownerComments, actorId: 'owner-b' },
        'photo-a',
        'version-a',
      ),
    ).toEqual([]);
    expect(
      linkedOwnerCommentMarkers(
        ownerAnnotations,
        ownerComments,
        'photo-a',
        'version-b',
      ),
    ).toEqual([]);
    expect(
      linkedOwnerCommentMarkers(
        { ...ownerAnnotations, inviteId: '' },
        ownerComments,
        'photo-a',
        'version-a',
      ),
    ).toEqual([]);
  });
});
