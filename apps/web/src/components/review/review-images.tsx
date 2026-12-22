'use client';

import Image from 'next/image';
import { API_BASE_URL } from '@/lib/api/base-url';

/** Properties for {@link ReviewImages}. */
export interface ReviewImagesProperties {
  /** The project both images belong to. */
  projectId: string;
  /** The binary file whose bytes would be replaced, or null for a new file. */
  replacedFileId: string | null;
  /** Where the API serves the new image, below the project, such as `pending-actions/{id}/image`. */
  newImagePath: string;
}

/**
 * Shows the image a review item would write, beside the one it replaces. Both come from the API's served
 * addresses, which send them unchanged with a sandbox for SVG; an image element never runs an SVG's script.
 *
 * @param props - The project, the replaced file and where the new image is served.
 * @returns One image for a new file, two side by side for a replacement.
 */
export function ReviewImages({ projectId, replacedFileId, newImagePath }: ReviewImagesProperties) {
  const project = `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}`;
  const pictures = [
    ...(replacedFileId === null ? [] : [{ label: 'Current image', src: `${project}/assets/${encodeURIComponent(replacedFileId)}` }]),
    { label: 'New image', src: `${project}/${newImagePath}` },
  ];
  return (
    <div className="grid grid-cols-2 gap-2">
      {pictures.map(({ label, src }) => (
        <figure key={label} className="flex min-w-0 flex-col gap-1">
          <Image
            src={src}
            alt={label}
            unoptimized
            width={320}
            height={160}
            crossOrigin="use-credentials"
            className="h-40 w-full rounded border bg-muted object-contain"
          />
          <figcaption className="text-xs text-muted-foreground">{label}</figcaption>
        </figure>
      ))}
    </div>
  );
}
