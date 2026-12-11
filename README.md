# msgme — a message-me-from-anywhere site

One public page where anyone can write to you. One private inbox (`/admin`) where you reply.

- No accounts for guests: they type a name (optional) and a message, then get their own
  conversation link where your reply appears live.
- Your inbox is protected by a passcode, with unread badges and live updates.
- Storage: Postgres (`DATABASE_URL`) when deployed, local SQLite otherwise.

## Run it locally

```bash
npm install     # only needed for Postgres support
node server.js
# public page: http://localhost:3000/
# your inbox : http://localhost:3000/admin
```

The first run creates a random passcode in `data/owner-pass.txt` and prints it.
Set your own with `ADMIN_PASS`.

## Settings (environment variables)

| Variable        | Default                        | What it does                                  |
| --------------- | ------------------------------ | --------------------------------------------- |
| `PORT`          | `3000`                         | Port to listen on                             |
| `OWNER_NAME`    | `Easin`                        | Name shown on the public page                 |
| `OWNER_TAGLINE` | `Send me anything — …`         | The line under your name                      |
| `OWNER_AVATAR`  | `💬`                           | Emoji in the avatar circle                    |
| `ADMIN_PASS`    | generated in `data/owner-pass.txt` | Passcode for `/admin`                     |
| `DATABASE_URL`  | *(empty → SQLite)*             | Postgres connection string                    |
| `DATA_DIR`      | `./data`                       | Where SQLite and the cookie secret live       |
| `SESSION_SECRET`| generated in `data/session-secret` | Signs your admin session cookie           |

## Deploy: Render (web) + Neon (database), free, no card

Render's free web service has an **ephemeral disk** (files are wiped on restart) and its
free Postgres **expires after 30 days**, so the messages live in a free Neon Postgres
instead. Both plans are free indefinitely and need no payment method.

1. Push this folder to a GitHub repo (private is fine).
2. Open <https://render.com/deploy?repo=https://github.com/EasinAra/msgme> — it reads the `render.yaml` blueprint automatically.
3. When asked for secrets, set `ADMIN_PASS` (your passcode for `/admin`) and later `DATABASE_URL` (Neon connection string).
4. Neon (neon.tech) → sign in with GitHub → **New project**.
5. In Neon, open **Connect** and copy the **pooled** connection string
   (`…-pooler.…neon.tech/neondb?sslmode=require`).
6. In Render → your service → **Environment** → add `DATABASE_URL` = that string, save.
   Render redeploys and creates the tables on boot.
7. Your site is at `https://<service>.onrender.com`.

Notes on the free tier: the service sleeps after 15 minutes idle and takes ~30–60 s to
wake on the next visit. That's normal. Any host with Node and a persistent Postgres (or
a disk, if you use SQLite) works the same way — a VPS, Fly.io, Railway, etc.

## Security notes

- Guests' conversation links are 128-bit random secrets; keep yours private.
- The admin passcode is compared in constant time; login attempts are rate limited.
- New conversations and messages are rate limited per IP.
- Nothing is sent to third parties; messages live in your own database.
