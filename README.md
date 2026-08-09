# Carom

Carom is a neon top-down paddle duel for the browser. Two paddles ricochet a spinning ball through a charcoal arena with fixed midfield obstacles. Paddle motion at impact adds spin, so shots curve after contact.

## Install

```bash
npm ci
```

## Development

```bash
npm run dev
```

Open the local Vite URL shown in the terminal.

## Production Build

```bash
npm run build
```

The static site is written to `dist/` with `dist/index.html` as the entry point. Serve `dist/` from the root of any static file server.

## Controls

- Menus: `W`/`S` or `Up`/`Down` to move, `Enter` or `Space` to confirm, `Esc` to go back.
- Solo: left paddle uses `W`/`S` or `Up`/`Down`; the right paddle is AI controlled.
- Versus: left paddle uses `W`/`S`; right paddle uses `Up`/`Down`.
- Match controls: `Esc` or `P` pauses, `M` toggles mute, backtick toggles the debug overlay.

The browser exposes `window.__carom` for deterministic automation and debugging.
