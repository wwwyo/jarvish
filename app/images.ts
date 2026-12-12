import {
  IMAGE_EDGE,
  IMAGE_TYPES,
  type ImageType,
  MAX_IMAGE_BASE64,
  MAX_IMAGES,
  MAX_THUMB_BASE64,
  type SentImage,
  THUMB_EDGE,
} from '../src/images.ts';

export interface Attached extends SentImage {
  key: string;
  preview: string;
}

interface Size {
  width: number;
  height: number;
}

const JPEG_QUALITY = 0.9;
const THUMB_QUALITY = 0.8;
const THUMB_BACKDROP = '#ffffff';

export function carriesFiles(transfer: Pick<DataTransfer, 'types'> | null): boolean {
  return transfer !== null && [...transfer.types].includes('Files');
}

const READABLE_TYPES: readonly string[] = [...IMAGE_TYPES, 'image/heic', 'image/heif'];

export function imageFiles(files: Iterable<Pick<File, 'type'>> | null | undefined): File[] {
  return [...(files ?? [])].filter((file): file is File => READABLE_TYPES.includes(file.type));
}

export function fitWithin(size: Size, edge: number): Size {
  const longest = Math.max(size.width, size.height);
  if (longest <= edge) return { width: size.width, height: size.height };
  const scale = edge / longest;
  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  };
}

export function encodedType(type: string): ImageType {
  return type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
}

export function withAttached(now: readonly Attached[], more: readonly Attached[]): Attached[] {
  return [...now, ...more].slice(0, MAX_IMAGES);
}

export function roomFor(now: readonly Attached[]): number {
  return Math.max(0, MAX_IMAGES - now.length);
}

export async function readImages(files: readonly File[], room: number): Promise<Attached[]> {
  const read = await Promise.all(files.slice(0, room).map((file) => readImage(file).catch(() => null)));
  return read.filter((image): image is Attached => image !== null);
}

async function readImage(file: File): Promise<Attached | null> {
  const bitmap = await createImageBitmap(file);
  try {
    const type = encodedType(file.type);
    let data = await encode(bitmap, IMAGE_EDGE, type, JPEG_QUALITY, null);
    let sent: ImageType = type;
    if (data.length > MAX_IMAGE_BASE64 && type === 'image/png') {
      data = await encode(bitmap, IMAGE_EDGE, 'image/jpeg', JPEG_QUALITY, THUMB_BACKDROP);
      sent = 'image/jpeg';
    }
    if (data.length > MAX_IMAGE_BASE64) return null;
    const thumb = await encode(bitmap, THUMB_EDGE, 'image/jpeg', THUMB_QUALITY, THUMB_BACKDROP);
    if (thumb.length > MAX_THUMB_BASE64) return null;
    return { key: crypto.randomUUID(), type: sent, data, thumb, preview: `data:${sent};base64,${data}` };
  } finally {
    bitmap.close();
  }
}

async function encode(
  bitmap: ImageBitmap,
  edge: number,
  type: ImageType,
  quality: number,
  backdrop: string | null,
): Promise<string> {
  const size = fitWithin(bitmap, edge);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no canvas');
  if (backdrop) {
    context.fillStyle = backdrop;
    context.fillRect(0, 0, size.width, size.height);
  }
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality));
  if (!blob) throw new Error('no image');
  return base64Of(blob);
}

async function base64Of(blob: Blob): Promise<string> {
  const url = await new Promise<string>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result));
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(blob);
  });
  return url.slice(url.indexOf(',') + 1);
}

export function withoutSent(now: readonly Attached[], sent: readonly SentImage[]): Attached[] {
  const gone = new Set<SentImage>(sent);
  return now.filter((image) => !gone.has(image));
}
