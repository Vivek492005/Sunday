# Sunday Hosted Gateway — Deployment Guide

Zero-config AI for Sunday IDE users. Users sign in with GitHub → AI works immediately. No API keys to copy.

## How it works

```
Sunday IDE → GitHub sign-in → OAuth token → sundayd → api.sunday.dev → OpenRouter/Groq
                                                                    (YOUR provider keys)
```

- **Auth**: GitHub / Google / Microsoft OAuth token (from the IDE sign-in)
- **Quota**: 200 requests/day per user (configurable)
- **Abuse**: per-minute rate limits + IP allowlist + audit log (already built)

## Deploy (Railway — ~5 min)

1. **Push this repo** (the `Dockerfile` + `railway.json` are in `packages/hosted-gateway/`)
2. **Railway dashboard** → New Project → Deploy from GitHub → select `Sunday` repo
3. Set **Root Directory** to `/` (the Dockerfile path is configured in `railway.json`)
4. **Variables** tab → add (see `.env.example` for the full list):
   ```
   OPENROUTER_API_KEY=<your key>      # or GROQ_API_KEY — at least one
   SUNDAY_HOSTED_SOCIAL_AUTH=1
   SUNDAY_HOSTED_DAILY_QUOTA=200
   SUNDAY_HOSTED_HOST=0.0.0.0
   SUNDAY_SESSION_SECRET=<generate: openssl rand -base64 48>
   ```
5. **Deploy** → Railway gives you a URL like `https://sunday-api.up.railway.app`
6. **Point the IDE at it**: set the default API URL
   - Option A (recommended): change `SUNDAY_DEFAULT_API_URL` in
     `packages/gateway/src/providers.ts` to your Railway URL, rebuild
   - Option B: users set `SUNDAY_API_URL` env var (for self-hosting)

## Redeploy on Render (the live gateway)

The public gateway runs on Render at `https://sunday-final-ide.onrender.com`.
Its service settings live in the Render dashboard (there is no `render.yaml`
in this repo), so a redeploy is a dashboard step for the account owner:

1. Open the Render dashboard and select the gateway service.
2. Click **Manual Deploy** and choose **Deploy latest commit** (branch `main`).
   To avoid this step next time, turn on **Auto-Deploy** in the service's
   build and deploy settings, so every push to `main` deploys.
3. In the service's **Environment** settings, check these variables:
   - `OPENROUTER_API_KEY` and/or `GROQ_API_KEY`: at least one.
   - `SUNDAY_HOSTED_SOCIAL_AUTH=1` and `SUNDAY_SESSION_SECRET`.
   - `SUNDAY_HOSTED_MODELS`: the models the gateway may serve. Leave it
     unset to serve free (`:free`) models only; that is the safe default.
   - `SUNDAY_GOOGLE_CLIENT_IDS`: only if the admin dashboard signs in with a
     different Google OAuth client than the IDE.
   - `GITHUB_TOKEN` (optional): a fine-grained token with no permissions,
     only public read. Without it, `/updates/check` shares GitHub's
     60-requests-an-hour limit with everything else on Render's IP; when that
     runs out it reads the newest release from github.com's own redirects
     instead (stable channel only), so the check still works.
4. **Check that the new code is live**, not only that the dashboard says
   "Live":

   ```
   curl https://sunday-final-ide.onrender.com/health
   ```

   The answer must name the package version and the commit Render built,
   for example `{"ok":true,"version":"1.0.0-beta.2","commit":"b73a77afdead"}`,
   and that commit must match the latest commit on `main` (`git log -1`).
   A build from before 17 Dec 2026 answers `{"ok":true,"version":"0.1.0"}`
   with no commit: that means the 12 Dec security fixes are not deployed yet.
   If the new version answers with `"commit":null`, the service did not pass
   its commit into the container. The version still shows the new build is
   live; to make the check exact, set `SUNDAY_GIT_COMMIT` to the deployed
   commit in the Environment settings.
   On the free plan the first request after a quiet period can take up to a
   minute while the service wakes up.

## Cost estimate

| Users | Requests/day | Model | Est. monthly cost |
|-------|-------------|-------|-------------------|
| 100   | ~5,000      | Llama 3.3 70B (Groq) | ~$10–30 |
| 1,000 | ~50,000     | Llama 3.3 70B (Groq) | ~$100–300 |

Groq's Llama is cheapest. OpenRouter gives more model choice at higher cost.
Start with Groq, add OpenRouter as failover.

## Power users (BYOK)

Users who set `OPENROUTER_API_KEY` / `GROQ_API_KEY` locally bypass the
hosted gateway entirely — unlimited, on their own quota. The router
prefers explicit `openrouter:` / `groq:` model refs.

## Monitoring

- `GET /health` → `{ ok, version, commit }` (health check, and which build is live)
- Audit log (stdout) → every request with GitHub login, model, tokens, status
- Watch for `quota_exceeded` (429) spikes = time to raise quota or add paid tier

## Security notes

- Provider keys live ONLY on the server — never in the IDE, never in git
- OAuth tokens are verified against the provider's userinfo endpoint (5-min cache)
- The gateway serves chat with OpenAI-style tool calling, but never runs a tool: calls go back to the user's own Sunday, which runs them locally and asks before anything dangerous. No shell, no file access on the server
- Token never logged (audit uses `gh:<id> (<login>)` fingerprint)
