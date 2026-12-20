import { z } from 'zod';

export const guestAlbumHeadingSchema = z
  .object({
    project: z.string().min(1),
    album: z.string().min(1),
    cover: z
      .object({ photoId: z.uuid(), versionId: z.uuid() })
      .strict()
      .nullable(),
  })
  .strict();
