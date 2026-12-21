import desktop from './desktop.json' with { type: 'json' };

export const DEFAULT_PORT = desktop.port;
export const DATA_DIR = desktop.dataDir;
export const WINDOWS = desktop.windows;
export const EVENTS = desktop.events;
export const FRAME = desktop.frame;
export const MICROPHONE_KEY = desktop.microphoneKey;
export const EVAL_FILES = desktop.eval;
export const APP_NAME = desktop.app.name;
export const APP_ID = desktop.app.id;
