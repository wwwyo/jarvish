import { WINDOWS } from '../desktop.ts';

export const SPACE_NAME = new RegExp(`^[a-z0-9][a-z0-9-]{0,${WINDOWS.spaceNameMax - 1}}$`);
