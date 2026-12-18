# Design — Navie

The source of the desktop app's colors, type and spacing. `apps/desktop/app/styles.css` opens with the two CSS blocks below, word for word, and `apps/desktop/test/styles.test.ts` fails when they differ or when a rule outside them writes a color that is not one of these tokens. To change a value, change it here and copy the block to the top of `apps/desktop/app/styles.css`.

## System
- Genre · modern-minimal
- Theme · macOS neutrals (gray by HSL lightness × 1000) with one warm orange for what waits on the owner; glass over the desktop
- Vibe · quiet, glassy, voice-first, out of the way

## Tokens

Palette tokens are named by hue and HSL lightness × 1000 (`--gray-965` is `#f5f5f7`). Everything else names a role and points at the palette. A translucent color is a palette token mixed with transparent: `color-mix(in srgb, var(--white) 8%, transparent)`. The UI SDK's own `--ui-*` variables are set from these tokens.

```css
:root {
  --black: #000000;
  --white: #ffffff;
  --gray-965: #f5f5f7;
  --gray-957: #f3f3f5;
  --gray-929: #ededed;
  --gray-616: #9a9aa0;
  --gray-567: #8e8e93;
  --gray-441: #6e6e73;
  --gray-394: #636366;
  --gray-231: #3a3a3c;
  --gray-171: #2a2a2d;
  --gray-143: #232326;
  --gray-118: #1d1d1f;
  --gray-114: #1c1c1e;
  --gray-102: #19191b;
  --gray-082: #141416;
  --gray-080: #141415;
  --gray-067: #111111;
  --gray-051: #0c0c0e;
  --red-771: #ff8a8a;
  --red-751: #ff8a80;
  --red-710: #ff6b6b;
  --red-671: #ff5f57;
  --red-614: #ff453a;
  --red-506: #dc2626;
  --red-467: #c62828;
  --clay-596: #d97757;
  --clay-445: #b4532f;
  --orange-651: #ffb74d;
  --orange-625: #ffb340;
  --orange-588: #febc2e;
  --orange-520: #ff9f0a;
  --orange-502: #f59e0b;
  --orange-437: #d97706;
  --orange-349: #b26a00;
  --green-504: #30d158;
  --green-492: #34c759;
  --green-471: #28c840;
  --green-335: #2e7d32;
  --blue-651: #4da3ff;
  --blue-575: #2f7cf6;
  --blue-198: #1b2a4a;
  --blue-076: #0b0f1c;
  color-scheme: light dark;
  font-family:
    system-ui,
    -apple-system,
    "Hiragino Sans",
    sans-serif;
  font-size: 14px;
  --gap: 10px;
  --background: Canvas;
  --line: color-mix(in srgb, currentColor 15%, transparent);
  --accent: var(--gray-118);
  --accent-ink: var(--white);
  --accent-soft: color-mix(in srgb, var(--accent) 10%, transparent);
  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  --ease-in-out: cubic-bezier(0.65, 0, 0.35, 1);
  --ui-ring: transparent;
  --glass-fill: color-mix(in srgb, var(--white) 58%, transparent);
  --glass-rim: color-mix(in srgb, var(--white) 75%, transparent);
  --glass-rim-low: color-mix(in srgb, var(--white) 12%, transparent);
  --glass-shine:
    inset 0 1px 0 color-mix(in srgb, var(--white) 60%, transparent),
    inset 0 -1px 1px color-mix(in srgb, var(--white) 15%, transparent);
  --glass-shadow:
    0 24px 60px color-mix(in srgb, var(--black) 28%, transparent),
    0 2px 8px color-mix(in srgb, var(--black) 10%, transparent);
  --glass-blur: blur(24px) saturate(1.9);
  --on-glass: color-mix(in srgb, var(--white) 40%, transparent);
  --round-glass: 28px;
  --round-inner: 16px;
  --picked: var(--green-492);
}

@media (prefers-color-scheme: dark) {
  :root {
    --picked: var(--green-504);
    --accent: var(--gray-965);
    --accent-ink: var(--gray-080);
    --glass-fill: color-mix(in srgb, var(--gray-118) 50%, transparent);
    --glass-rim: color-mix(in srgb, var(--white) 32%, transparent);
    --glass-rim-low: color-mix(in srgb, var(--white) 6%, transparent);
    --glass-shine:
      inset 0 1px 0 color-mix(in srgb, var(--white) 18%, transparent),
      inset 0 -1px 1px color-mix(in srgb, var(--white) 5%, transparent);
    --on-glass: color-mix(in srgb, var(--white) 6%, transparent);
  }
}

@media (prefers-reduced-transparency: reduce) {
  :root {
    --glass-fill: var(--gray-965);
    --glass-blur: none;
  }
}

@media (prefers-reduced-transparency: reduce) and (prefers-color-scheme: dark) {
  :root {
    --glass-fill: var(--gray-143);
  }
}

@media (prefers-contrast: more) {
  :root {
    --glass-rim: currentColor;
    --glass-rim-low: currentColor;
  }
}
```

## Components

```css
.glass {
  border: 1px solid transparent;
  background:
    linear-gradient(var(--glass-fill), var(--glass-fill)) padding-box,
    linear-gradient(170deg, var(--glass-rim), var(--glass-rim-low) 35%, var(--glass-rim-low) 70%, var(--glass-rim))
      border-box;
  box-shadow: var(--glass-shine), var(--glass-shadow);
  -webkit-backdrop-filter: var(--glass-blur);
  backdrop-filter: var(--glass-blur);
}
```

## Icons
- lucide (`lucide-react`), 24px grid, the library's stroke. No other icon set.

## Logo
- Logomark: a speech bubble (`assets/logo/jarvish-symbol.svg`, dark `-dark.svg`) in `#1f2a44` with an orange bar `#ffb547` and a white line.
- Wordmark: `assets/logo/jarvish-wordmark.svg` in Inter (`assets/logo/OFL-Inter.txt`), drawn as paths.
- Usage: the logo SVGs carry their own colors; they are assets, not app tokens.
- Assets: `assets/logo/` (light and dark of the logo, symbol and wordmark).

## Motion
- Two easings, `--ease-out` for entering and `--ease-in-out` for moving. Every animation has a `prefers-reduced-motion: reduce` rule in `apps/desktop/app/styles.css`.

## Exports
- The top of `apps/desktop/app/styles.css` (the Tokens and Components blocks above). The test checks it.

## Notes
- Extracted from `apps/desktop/app/styles.css` on 2026-12-09. Frames Navie draws (served from `frame:`) choose their own colors and are not bound by this file.
