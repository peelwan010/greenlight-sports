# GreenLight Sports

Personal football and basketball prediction dashboard. Data comes from ESPN's public feed plus bundled model history in `data/`; no API keys or database are needed.

## Web

```bash
npm install
npm run dev        # http://localhost:3000
npm run build && npm start
```

## Install as an app (Windows and iPhone)

The site is a PWA (`public/manifest.webmanifest`, icons in `public/icons/`, `app/icon.png`, `app/apple-icon.png`, metadata in `app/layout.tsx`).

- **Windows:** open the site in Chrome or Edge → click the Install icon in the address bar (or menu → Apps → Install this site as an app). It opens in its own window with a taskbar, Start menu and desktop shortcut.
- **iPhone:** open the site in Safari → Share → **Add to Home Screen**. It opens full-screen with the GreenLight icon and no browser bar.
- Both always run the latest version of the app, because nothing is installed locally.

Icons are regenerated with `npm run icons` (`tools/make-icons.mjs`).

## Deploy on Cloudflare Workers

The app is configured for Cloudflare Workers with `@opennextjs/cloudflare` (`wrangler.jsonc`, `open-next.config.ts`). Bundled data in `data/` is imported at build time so the worker needs no filesystem.

```bash
npm run cf:build      # Next build + worker bundle in .open-next/
npm run cf:preview    # run the worker locally
npm run cf:deploy     # deploy to your Cloudflare account (needs `npx wrangler login` or CLOUDFLARE_API_TOKEN)
```

### Short link on Cloudflare Pages

The site is also served at https://greenlight-sports.pages.dev: a Pages project (`greenlight-sports`) whose `cloudflare/pages-proxy/_worker.js` forwards every request to the Worker above. To recreate or update it:

```bash
npx wrangler pages project create greenlight-sports --production-branch=main
npx wrangler pages deploy cloudflare/pages-proxy --project-name=greenlight-sports --branch=main
```

Only the Worker needs redeploying when the app changes; the Pages proxy stays as is.

## Checks

```bash
npm run typecheck && npm run lint && npm test && npm run build
```
