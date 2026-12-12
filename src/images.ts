export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

export type ImageType = (typeof IMAGE_TYPES)[number];

export const MAX_IMAGES = 6;

export const IMAGE_EDGE = 1568;

export const THUMB_EDGE = 240;

export const MAX_IMAGE_BASE64 = Math.ceil((5 * 1024 * 1024 * 4) / 3);

export const MAX_THUMB_BASE64 = 200_000;

export interface PromptImage {
  type: ImageType;
  data: string;
}

export interface SentImage extends PromptImage {
  thumb: string;
}

export function isImageType(type: string): type is ImageType {
  return (IMAGE_TYPES as readonly string[]).includes(type);
}

export function thumbUrl(thumb: string): string {
  return `data:image/jpeg;base64,${thumb}`;
}
