import { useLayoutEffect, useRef, useState } from 'react';
import type { GuestSharedAnnotationItem } from '../../../packages/contracts/src/annotation-threads';
import type { GuestCommentItem } from '../../../packages/contracts/src/guest-comments';
import type { OwnerAnnotationItem } from '../../../packages/contracts/src/owner-annotations';
import type { OwnerCommentThreadItem } from '../../../packages/contracts/src/owner-comments';
import { ANNOTATION_COORDINATE_SCALE } from '../../../packages/contracts/src/annotation-geometry';
import './lightbox-comment-markers.css';

export type GuestMarkerSnapshot<T> = {
  guestId: string;
  photoId: string;
  versionId: string;
  items: T[];
};
export type GuestMarkerAnnotations =
  GuestMarkerSnapshot<GuestSharedAnnotationItem>;
export type GuestMarkerComments = GuestMarkerSnapshot<GuestCommentItem>;
export type OwnerMarkerSnapshot<T> = {
  actorId: string;
  inviteId: string;
  photoId: string;
  versionId: string;
  items: T[];
};
export type OwnerMarkerAnnotations = OwnerMarkerSnapshot<OwnerAnnotationItem>;
export type OwnerMarkerComments = OwnerMarkerSnapshot<OwnerCommentThreadItem>;
export type LightboxCommentMarker = {
  annotationId: string;
  commentId: string;
  number: number;
  x: number;
  y: number;
};

/** Only combine server-authorized snapshots from the same identity and version. */
export function linkedGuestCommentMarkers(
  annotations: GuestMarkerAnnotations | null,
  comments: GuestMarkerComments | null,
  photoId: string,
  versionId: string,
): LightboxCommentMarker[] {
  if (
    !annotations ||
    !comments ||
    annotations.guestId !== comments.guestId ||
    annotations.photoId !== photoId ||
    comments.photoId !== photoId ||
    annotations.versionId !== versionId ||
    comments.versionId !== versionId
  )
    return [];
  return projectLinkedMarkers(
    annotations.items,
    comments.items,
    photoId,
    versionId,
  );
}

/** Owner snapshots must have both selected the same invite and authenticated actor. */
export function linkedOwnerCommentMarkers(
  annotations: OwnerMarkerAnnotations | null,
  comments: OwnerMarkerComments | null,
  photoId: string,
  versionId: string,
): LightboxCommentMarker[] {
  if (
    !annotations ||
    !comments ||
    !annotations.actorId ||
    !annotations.inviteId ||
    annotations.actorId !== comments.actorId ||
    annotations.inviteId !== comments.inviteId ||
    annotations.photoId !== photoId ||
    comments.photoId !== photoId ||
    annotations.versionId !== versionId ||
    comments.versionId !== versionId
  )
    return [];
  return projectLinkedMarkers(
    annotations.items,
    comments.items,
    photoId,
    versionId,
  );
}

function projectLinkedMarkers(
  annotations: Array<GuestSharedAnnotationItem | OwnerAnnotationItem>,
  comments: Array<GuestCommentItem | OwnerCommentThreadItem>,
  photoId: string,
  versionId: string,
): LightboxCommentMarker[] {
  const validAnnotations = annotations.filter(
    (item) =>
      item.photoId === photoId &&
      item.versionId === versionId &&
      item.state === 'open' &&
      item.commentId !== null &&
      item.geometry !== null,
  );
  const numbers = new Map<string, number>();
  for (const comment of comments) {
    if (
      comment.photoId !== photoId ||
      comment.versionId !== versionId ||
      comment.state !== 'open' ||
      comment.body === null ||
      !validAnnotations.some((item) => item.commentId === comment.commentId)
    )
      continue;
    if (!numbers.has(comment.commentId))
      numbers.set(comment.commentId, numbers.size + 1);
  }
  return validAnnotations.flatMap((item) => {
    const geometry = item.geometry;
    const number = item.commentId ? numbers.get(item.commentId) : undefined;
    if (!geometry || !item.commentId || number === undefined) return [];
    let x: number, y: number;
    if (geometry.type === 'point') ({ x, y } = geometry);
    else if (geometry.type === 'rectangle') {
      x = geometry.x + geometry.width / 2;
      y = geometry.y + geometry.height / 2;
    } else {
      const xs = geometry.points.map((p) => p.x);
      const ys = geometry.points.map((p) => p.y);
      x = (Math.min(...xs) + Math.max(...xs)) / 2;
      y = (Math.min(...ys) + Math.max(...ys)) / 2;
    }
    return [
      {
        annotationId: item.annotationId,
        commentId: item.commentId,
        number,
        x: x / ANNOTATION_COORDINATE_SCALE,
        y: y / ANNOTATION_COORDINATE_SCALE,
      },
    ];
  });
}

/** Render inside the zoom image wrapper, aligned to the contained image, not its letterbox. */
export function LightboxCommentMarkers({
  markers,
  onActivate,
}: {
  markers: LightboxCommentMarker[];
  onActivate: (commentId: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  useLayoutEffect(() => {
    const layer = ref.current;
    const parent = layer?.parentElement;
    const image = parent?.querySelector('img');
    if (!layer || !parent || !image) return;
    const update = () => {
      const frame = parent.getBoundingClientRect();
      const rect = image.getBoundingClientRect();
      if (
        !image.naturalWidth ||
        !image.naturalHeight ||
        !rect.width ||
        !rect.height
      ) {
        setBounds(null);
        return;
      }
      const scale = Math.min(
        rect.width / image.naturalWidth,
        rect.height / image.naturalHeight,
      );
      const width = image.naturalWidth * scale,
        height = image.naturalHeight * scale;
      setBounds({
        x: rect.left - frame.left + (rect.width - width) / 2,
        y: rect.top - frame.top + (rect.height - height) / 2,
        width,
        height,
      });
    };
    const observer = new ResizeObserver(update);
    observer.observe(parent);
    observer.observe(image);
    image.addEventListener('load', update);
    update();
    return () => {
      observer.disconnect();
      image.removeEventListener('load', update);
    };
  }, []);
  return (
    <div ref={ref} className="kino-comment-markers" aria-label="照片留言標記">
      {bounds &&
        markers.map((marker) => (
          <button
            type="button"
            key={marker.annotationId}
            className="kino-comment-marker"
            aria-label={`查看第 ${marker.number} 則留言`}
            style={{
              left: bounds.x + marker.x * bounds.width,
              top: bounds.y + marker.y * bounds.height,
            }}
            onClick={(event) => {
              event.stopPropagation();
              onActivate(marker.commentId);
            }}
          >
            {marker.number}
          </button>
        ))}
    </div>
  );
}
