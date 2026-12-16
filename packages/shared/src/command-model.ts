export const COMMAND_MODELS = {
  jev: { name: 'Jev', maker: 'TypeSafe', key: 'TYPESAFE_API_KEY' },
} as const;

export type CommandModel = keyof typeof COMMAND_MODELS;

export const COMMAND_MODEL_IDS = Object.keys(COMMAND_MODELS) as [CommandModel, ...CommandModel[]];

export const DEFAULT_COMMAND_MODEL: CommandModel = 'jev';

export function isCommandModel(value: unknown): value is CommandModel {
  return COMMAND_MODEL_IDS.some((id) => id === value);
}

export function commandModelKey(model: CommandModel): string {
  return COMMAND_MODELS[model].key;
}
