import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { BASE_INSTRUCTIONS, WORK_INSTRUCTIONS } from '../../wrapper/instructions.ts';
import { serverInstructions, workServerInstructions } from '../../wrapper/server-instructions.ts';

describe('the built-in instructions', () => {
  it('keep replies plain text the length of a conversation, which SOUL.md cannot change', () => {
    expect(BASE_INSTRUCTIONS).toContain('Every reply is shown as plain text');
    expect(BASE_INSTRUCTIONS).not.toContain('aloud');
    expect(BASE_INSTRUCTIONS).toContain('Give the long version');
    const soul = readFileSync(join(import.meta.dirname, '..', '..', 'wrapper', 'SOUL.md'), 'utf8');
    expect(soul).not.toContain('This is a conversation');
  });

  it('keep a reply to the conclusion, a short reason when it went wrong and the next step, without the story of how', () => {
    expect(BASE_INSTRUCTIONS).toContain('one or two short sentences: the conclusion first');
    expect(BASE_INSTRUCTIONS).toContain("when it didn't go as asked, the reason\nin a few plain words");
    expect(BASE_INSTRUCTIONS).toContain('Leave\nout how you got there');
    expect(BASE_INSTRUCTIONS).not.toContain('why a step was stopped');
  });

  it('answer one meaning of the words, without what-ifs about another', () => {
    expect(BASE_INSTRUCTIONS).toContain('answer the likeliest meaning alone');
    expect(BASE_INSTRUCTIONS).toContain('never add what you would say had they meant something else, how\nyou took');
  });

  it('say each thing once in a turn, not again when a step is done', () => {
    expect(BASE_INSTRUCTIONS).toContain('Say each thing once in a turn');
  });

  it('tell only news, never the steps or the moment a change takes effect that the user already knows', () => {
    expect(BASE_INSTRUCTIONS).toContain('Tell the user only news: never\nadd what they already know');
    expect(BASE_INSTRUCTIONS).toContain('when a change takes effect');
    expect(WORK_INSTRUCTIONS).toContain('the steps the\nuser always takes next');
  });

  it('propose rather than ask: the card asks for a yes, so the text never does', () => {
    expect(BASE_INSTRUCTIONS).toContain("Propose, don't ask.");
    expect(BASE_INSTRUCTIONS).toContain("asked on Jarvis's card, so never ask for it in your text");
    expect(BASE_INSTRUCTIONS).not.toContain('Shall I');
    expect(BASE_INSTRUCTIONS).not.toContain('Always confirm');
    expect(BASE_INSTRUCTIONS).toContain('Never take a\nstep that cannot be undone');
    const soul = readFileSync(join(import.meta.dirname, '..', '..', 'wrapper', 'SOUL.md'), 'utf8');
    expect(soul).not.toContain('give the options');
    expect(soul).not.toContain('Offer to do it');
  });

  it('say once, here, that the card asks: the jarvis server does not repeat it', () => {
    const text = serverInstructions({ browserMode: 'own' });
    expect(text).not.toContain('again in your text');
    expect(text).not.toContain('Steps on the Mac');
  });

  it('keep each space to one subject without the skill being read', () => {
    expect(serverInstructions()).toContain('One space holds one subject');
  });

  it('leave a step the screen shows without words, unless it fails', () => {
    const text = serverInstructions();
    expect(text).toContain('A step whose result shows on screen');
    expect(text).toContain('Say something only when it fails');
  });

  it('name the memory and its rules only when the memory is there', () => {
    expect(serverInstructions({ browserMode: 'own' })).not.toContain('memory_search');
    const text = serverInstructions({ browserMode: 'own' }, undefined, true);
    expect(text).toContain("the user's long-term memory");
    expect(text).toContain('jarvis-memory');
    expect(text).toContain('memory_search');
  });

  it('read the raw log before asking what words that point back mean', () => {
    expect(serverInstructions(undefined, undefined, true)).toContain(
      'read the end of the raw log (memory_read with a negative offset',
    );
  });

  it('name the board, its skill and where specialist work goes only when the board is on', () => {
    expect(serverInstructions({ browserMode: 'own' })).not.toContain('jarvis-board');
    const text = serverInstructions({ browserMode: 'own' }, undefined, false, true);
    expect(text).toContain('the Vercel board');
    expect(text).toContain('jarvis-board');
    expect(text).toContain('go on the Vercel board, never to work_start, however long they take: this comes before');
    expect(text).toContain(
      'One that needs nothing from the user gets only a reaction on that post (board_do react), no words.',
    );
    expect(text).toContain('What you only show the user on screen stays yours');
  });

  it('tell the conversation it runs no commands, and only work sessions how the sandbox holds theirs', () => {
    const text = serverInstructions({ browserMode: 'own' });
    expect(text).toContain('You run no commands. Hand a task that needs one');
    expect(text).not.toContain('sandbox');
    expect(workServerInstructions(true, false)).not.toContain('sandbox');
    expect(workServerInstructions(true, true)).toContain('Your commands run in a sandbox');
    expect(workServerInstructions(false, false)).toBe('');
  });

  it('write the sentence about a window before the tool that shows it, so it shows while the window fills', () => {
    expect(BASE_INSTRUCTIONS).toContain('Write first, then show:');
  });
});
