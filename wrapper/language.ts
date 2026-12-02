// The language Jarvis answers in: the owner picks it in the settings window, and it is never guessed from what
// they say. It is kept here so every part reads the same pick: the harness is told it with each message, the app
// shows its words in it, and the voice reads it (GET /language) to know which language it hears and speaks.
import { Hono } from 'hono';
import * as v from 'valibot';
import { isLanguage, LANGUAGES, type Language } from '../src/language.ts';

/** Where the pick is kept (the wrapper's Store). */
export interface LanguageStore {
  language(): Language;
  setLanguage(language: Language): void;
}

const languageBody = v.object({ language: v.custom<Language>(isLanguage) });

/** GET answers the pick and the languages there are; PUT keeps a new pick. app.ts checks the token first. */
export function languageRoutes(store: LanguageStore): Hono {
  const app = new Hono();
  const answer = () => ({ language: store.language(), languages: LANGUAGES });
  app.get('/', (c) => c.json(answer()));
  app.put('/', async (c) => {
    const body = v.safeParse(languageBody, await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: `language must be one of ${Object.keys(LANGUAGES).join(', ')}` }, 400);
    store.setLanguage(body.output.language);
    return c.json(answer());
  });
  return app;
}
