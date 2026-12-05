import { WINDOWS } from '../desktop.ts';

export const WINDOW_NAME = new RegExp(`^[a-z0-9][a-z0-9-]{0,${WINDOWS.viewNameMax - 1}}$`);
