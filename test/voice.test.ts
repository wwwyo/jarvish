import { describe, expect, test } from 'vitest';
import { isVoiceConversation } from '../src/agents/voice.ts';

describe('isVoiceConversation', () => {
  test('matches the conversation voice/ uses and names starting with voice-', () => {
    expect(isVoiceConversation('voice')).toBe(true);
    expect(isVoiceConversation('voice-kitchen')).toBe(true);
  });

  test('leaves chat conversations alone, including ones that only contain the word', () => {
    expect(isVoiceConversation('main')).toBe(false);
    expect(isVoiceConversation('voicemail')).toBe(false);
    expect(isVoiceConversation('my-voice')).toBe(false);
  });
});
