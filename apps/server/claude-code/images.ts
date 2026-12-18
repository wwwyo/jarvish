import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ImageType, PromptImage } from '@navie/shared/images.ts';

const EXTENSIONS: Record<ImageType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

export function imagesFolder(workDir: string, conversationId: string): string {
  return join(workDir, 'images', conversationId);
}

export async function saveImages(folder: string, images: readonly PromptImage[]): Promise<string[]> {
  if (images.length === 0) return [];
  await mkdir(folder, { recursive: true, mode: 0o700 });
  return Promise.all(
    images.map(async (image) => {
      const path = join(folder, `${randomUUID()}.${EXTENSIONS[image.type]}`);
      await writeFile(path, Buffer.from(image.data, 'base64'), { mode: 0o600 });
      return path;
    }),
  );
}

export function withImagePaths(text: string, paths: readonly string[]): string {
  if (paths.length === 0) return text;
  const note = ['Images attached (open with Read):', ...paths.map((path) => `- ${path}`)].join('\n');
  return text === '' ? note : `${text}\n\n${note}`;
}

export async function removeImages(paths: readonly string[]): Promise<void> {
  await Promise.all(paths.map((path) => rm(path, { force: true })));
}

export async function forgetImages(workDir: string, conversationId: string): Promise<void> {
  await rm(imagesFolder(workDir, conversationId), { recursive: true, force: true });
}
