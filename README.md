# AioGrub

## Customer site

- **`index.html`** — storefront only (no Admin button).
- **`foodrun.config.js`** — optional defaults; live pricing also loads from **`/api/store-config`**.

## Admin (separate)

- **`admin.html`** — dashboard: order history, stats, discount settings.
- **Not linked** from the customer site. Bookmark the URL yourself.
- On production, set a strong **`FOODRUN_ADMIN_PASS`**. Optionally block public access (see server comments).

## Run as a real site

```powershell
cd C:\Users\Administrator\foodrun
copy .env.example .env
# Edit .env: FOODRUN_API_KEY, FOODRUN_ADMIN_PASS
npm install
npm start
```

| URL | Who |
|-----|-----|
| http://localhost:3000/ | Customers |
| http://localhost:3000/admin.html | You (admin password) |

Orders are saved to **`data/orders.json`** when customers complete checkout.

## Restaurants / Woolix chains

**Not automatic on the old single HTML file** — AioGrub only searched a **hardcoded list** in `index.html`.

With **`npm start`**, the server **syncs brand slugs from Woolix’s public OpenAPI** on boot, **every 6 hours**, and via Admin → **Restaurants → Sync from Woolix**. New Food Pickup chains land in **`brands.json`** on your persistent data disk; customers load them from **`GET /api/brands`**. Chains Woolix marks **temporarily offline** in the doc stay hidden from ordering.

A location still only shows up if Woolix returns stores for that ZIP (same as before).

## Deploy

Host on any Node host (Railway, Render, VPS):

1. Set env: `FOODRUN_API_KEY`, `FOODRUN_ADMIN_PASS`, optional `PORT`.
2. Run `npm start`.
3. Point your domain at the service.
4. Persist the **`data/`** folder (volume) so order history survives restarts.

For static-only hosting without Node, you lose server order history and must expose an API key in config — not recommended for a public store.