# Landing page

`/` shows the cover page with an endless 3D canvas of Pokémon cards. `/play` is the game.
A visitor with a battle session in progress is sent from `/` straight to `/play`.

## Run it

```bash
npm run dev --workspace=@pokemon/server   # one terminal
npm run dev --workspace=@pokemon/client   # another, then open http://localhost:5173
```

Controls: drag to pan, scroll or pinch to fly, `W`/`↑` forward, `S`/`↓` back, `A`/`←` and `D`/`→`
sideways. Click a card for details, `Escape` closes them. `Enter` presses START.

## Settings

Everything is in `apps/client/src/landing/config.ts` (`LANDING_CONFIG`): title, game route,
speed, card density, fog distance and colours.

- **Flight speed:** `speed.drift` (and `speed.reducedMotionDrift`).
- **Density:** `space.desktop.chunkSize` / `space.mobile.chunkSize`. Smaller is denser.

## Card data

The cards read `src/landing/pokemonCards.json`, a generated copy of `data/pokemon.json`
(150 species; Ditto is left out on purpose). After changing the data, run:

```bash
node apps/client/scripts/generate-landing-cards.mjs
```

A unit test fails if the copy is out of date.

## Sprites

Cards and the detail panel use `SpriteUrlResolver`, so production uses the self-hosted files in
`/sprites/` (see [SPRITE_SELF_HOSTING.md](SPRITE_SELF_HOSTING.md)). A card whose sprite is missing
shows a placeholder. A sprite host on another domain must allow cross-origin requests (CORS),
or the cards show placeholders.

## Testing

If dev servers are already running on ports 3000 and 5173, Playwright reuses them and the
single-player tests can fail because the bot delay is on. Use other ports (Git Bash):

```bash
cd apps/client && E2E_SERVER_PORT=3100 E2E_CLIENT_PORT=5273 npx playwright test
```

## Deferred deployment changes

Not applied yet. Each needs the owner's approval first.

### 1. `Caddyfile`: do not cache `/play` (recommended)

Only `/` and `/index.html` are marked `no-cache`, so a browser may keep an old `/play` page after
a deploy and show a blank or outdated screen until refreshed. Change:

```caddyfile
@html path / /index.html
```

to:

```caddyfile
@html path / /index.html /play
```

The Caddyfile is built into the web image, so deploying it needs only a new web image.

### 2. `Dockerfile.web`: read the game data directly (optional)

This would remove the generated copy. In the client build stage, add before the build step:

```dockerfile
COPY data/pokemon.json ./data/
```

Then import `data/pokemon.json` in `apps/client/src/landing/cards.ts`, and delete
`pokemonCards.json`, its script and its sync test.
