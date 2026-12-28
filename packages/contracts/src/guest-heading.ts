import { z } from 'zod';

export const guestAlbumHeadingSchema = z
  .object({
    project: z.string().min(1),
    workspace: z.string().min(1).optional(),
    albums: z
      .array(
        z
          .object({
            id: z.uuid(),
            name: z.string().min(1),
            linkId: z.number().int().positive().safe(),
            cover: z
              .object({ photoId: z.uuid(), versionId: z.uuid() })
              .strict()
              .nullable(),
          })
          .strict(),
      )
      .optional(),
    album: z.string().min(1),
    cover: z
      .object({ photoId: z.uuid(), versionId: z.uuid() })
      .strict()
      .nullable(),
  })
  .strict();
