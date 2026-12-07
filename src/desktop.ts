import tauri from '../src-tauri/tauri.conf.json' with { type: 'json' };
import desktop from './desktop.json' with { type: 'json' };

export const DEFAULT_PORT = desktop.port;
export const DATA_DIR = desktop.dataDir;
export const WINDOWS = desktop.windows;
export const EVENTS = desktop.events;
export const VISUAL = desktop.visual;
export const EVAL_FILES = desktop.eval;
export const BOARD_PAGE = desktop.board;
export const APP_NAME = tauri.productName;
export const APP_ID = tauri.identifier;
