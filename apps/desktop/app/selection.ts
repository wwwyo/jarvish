import type { SelectionAnswer, SelectionCall } from '@navie/shared/selection.ts';
import { invoke } from '@tauri-apps/api/core';

export type ReadSelected = (call: SelectionCall) => Promise<string | null>;

const NATIVE_SELECTED: ReadSelected = ({ pid, bounds }) => invoke<string | null>('selected_text', { pid, bounds });

export async function answerSelectionCall(
  call: SelectionCall,
  read: ReadSelected = NATIVE_SELECTED,
): Promise<SelectionAnswer> {
  try {
    return { selected: await read(call) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
