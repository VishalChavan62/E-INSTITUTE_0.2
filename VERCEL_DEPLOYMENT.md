# E-INSTITUTE — Vercel Production Deployment Guide

## 1. Vercel Project Configuration

- **Framework Preset:** `Vite` (also declared in `vercel.json`)
- **Root Directory:** `./`
- **Build Command:** `npm run build`
- **Output Directory:** `dist`
- **Node.js Version:** `20.x` (or `22.x` LTS)

SPA client routes (`/login`, `/admin/*`, `/hod/*`, `/faculty/*`, `/student/*`, `/lab-assistant/*`, `/activity-coordinator/*`, `/timetable-coordinator/*`, `/change-password`) are routed cleanly to `/index.html` by `vercel.json`, while `/assets/*`, `/icons/*`, `/reports/*`, `/sw.js`, `/manifest.webmanifest`, `/offline.html`, and `/favicon.svg` are served directly with appropriate cache and security headers.

## 2. Required Vercel Environment Variables

Configure these exact variable names under **Vercel Project → Settings → Environment Variables** (Production, Preview, and Development as needed):

| Variable Name | Purpose |
|---|---|
| `VITE_SUPABASE_URL` | Public Supabase Project HTTPS URL (`https://<project-ref>.supabase.co`) |
| `VITE_SUPABASE_ANON_KEY` | Public Supabase `anon` / `publishable` client key |

Never configure `SUPABASE_SERVICE_ROLE_KEY` or any private secret with a `VITE_` prefix.

## 3. Supabase Cloud Backend Prerequisites (Manual One-Time Steps)

Before testing full production features live against Supabase Cloud:

1. Apply pending SQL migration in the Supabase SQL Editor:
   - `supabase/migrations/031_compatibility_and_security_hardening.sql` (migrations `020`–`030` are already deployed on Supabase Cloud; `031` syncs missing `014` columns, Layer 3 RLS hardening, and atomic attendance RPCs).
2. Deploy Supabase Edge Functions via Supabase CLI:
   ```bash
   supabase functions deploy admin-hod-manager
   supabase functions deploy hod-staff-manager
   supabase functions deploy student-auth-manager
   ```
3. Configure Edge Function `ALLOWED_ORIGINS` secret in Supabase Dashboard (optional allowlist restricting browser origins to your production Vercel URL & custom domain, e.g. `https://e-institute.vercel.app`).

## 4. Post-Deployment Verification Checklist

1. Open `/` and verify Neon Dark landing UI and Light/Dark theme switch load with zero browser console or 404 asset errors.
2. Refresh `/login` and `/privacy` directly in the browser address bar to confirm `vercel.json` SPA rewrites return HTTP `200` (not `404`).
3. Inspect `/manifest.webmanifest`, `/sw.js`, and `/icons/icon-192.png` to verify PWA installability.
4. Sign in interactively as Admin, verify `/admin/hods` and `/admin/students`, test HOD & Faculty password management, and verify cross-branch HOD isolation and first-login `/change-password` enforcement.
