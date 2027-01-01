# AioGrub — Cloudflare domain + live hosting

AioGrub needs **Node.js** (not Cloudflare Pages alone). Typical setup:

**Cloudflare** = domain + DNS  
**Render** (or Railway) = runs `npm start` + your API key

---

## Phase 1 — Domain (you)

1. [Cloudflare Dashboard](https://dash.cloudflare.com) → **Domain Registration** → buy your name.
2. Leave DNS on Cloudflare (default).

---

## Phase 2 — Put code on GitHub

Render deploys from Git. On your PC (in the `foodrun` folder):

```powershell
cd C:\Users\Administrator\foodrun
git init -b main
git add -A
git commit -m "FoodRun ready for deploy"
```

Create an empty repo on [github.com/new](https://github.com/new) (no README), then:

```powershell
git remote add origin https://github.com/YOUR_USER/YOUR_REPO.git
git push -u origin main
```

`.env` is gitignored — never commit API keys.

---

## Phase 3 — Render (host)

1. Sign up at [render.com](https://render.com) → log in with GitHub.
2. **New +** → **Web Service** → connect your `foodrun` repo.
3. Settings:
   - **Runtime:** Node
   - **Build command:** `npm install`
   - **Start command:** `npm start`
   - **Instance:** **Starter** (or higher) if you want accounts, orders, and admin settings to survive deploys — **Free wipes all `data/` on every deploy**.
4. **Environment** → add:

   | Key | Value |
   |-----|--------|
   | `FOODRUN_API_KEY` | your `dda_…` Woolix key |
   | `FOODRUN_ADMIN_PASS` | strong admin password |
   | `AUTO_SYNC_BRANDS` | `1` |

   Optional: `FOODRUN_CRYPTO_ADDRESS`, `FOODRUN_CONTACT_URL`, `FOODRUN_CONTACT_DISPLAY`

5. **Upgrade to Starter** (Disks are not available on Free).

6. **Disks** → **Add disk** (1 GB) → mount path:

   ```
   /var/data
   ```

7. **Environment** → add:

   | Key | Value |
   |-----|--------|
   | `FOODRUN_DATA_DIR` | `/var/data` |

   User accounts (`users.json`), orders, and `store-config.json` are stored **only** under this path. Brand catalog files in the repo `data/` folder still ship with each deploy.

   Or apply `render.yaml` as a Blueprint (includes disk + env).

6. **Create Web Service** → wait for deploy → open the `*.onrender.com` URL.
7. Test: homepage → ZIP search → `https://YOUR-APP.onrender.com/admin.html`

---

## Phase 4 — Connect Cloudflare domain

1. Render → your service → **Settings** → **Custom Domains** → add `yourdomain.com` and `www.yourdomain.com`.
2. Render shows a **CNAME target** (e.g. `foodrun-xxxx.onrender.com`).
3. Cloudflare → **DNS** → **Records**:

   | Type | Name | Target |
   |------|------|--------|
   | CNAME | `@` | `your-service.onrender.com` (orange cloud **Proxied** is OK) |
   | CNAME | `www` | same target |

   If Cloudflare blocks CNAME on apex `@`, use **CNAME flattening** (automatic on Pro) or point `@` to Render’s A record if they provide one.

4. Cloudflare → **SSL/TLS** → **Full** (not “Flexible”).
5. Wait 5–15 minutes → visit `https://yourdomain.com`.

---

## Phase 5 — After launch

1. Admin → Settings: discount, payments (crypto wallet, Telegram link).
2. Change default admin password if you ever used `admin123` locally.
3. Backup `data/` occasionally (download from host or use disk snapshots).

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| ZIP search fails | `FOODRUN_API_KEY` set on Render? Redeploy after env change. |
| Everything “deleted” after deploy | Free tier = ephemeral disk. Use **Starter + 1GB disk at `/var/data`** + `FOODRUN_DATA_DIR=/var/data`. Check `GET /api/health` → `persistence.ok`. |
| Admin 401 | `FOODRUN_ADMIN_PASS` on server matches what you type. |
| Site sleeps (free) | Upgrade plan or use a uptime ping (optional). |

Railway/Fly work too — same idea: Node + env vars + persistent `data/`.