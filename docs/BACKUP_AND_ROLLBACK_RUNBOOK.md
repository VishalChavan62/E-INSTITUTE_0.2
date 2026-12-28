# E-INSTITUTE — Backup, Disaster Recovery & Rollback Runbook

## 1. Automated Database Backups (Supabase Cloud)
- **Production tier requirement**: Supabase Pro plan enables automated daily backups (7-day retention) and optional Point-in-Time Recovery (PITR) add-on.
- **Verification steps** (owner access in Supabase Dashboard):
  1. Open Project Settings → Database → Backups.
  2. Confirm daily backup schedule is active and inspect latest successful backup timestamp.
  3. Confirm whether PITR is enabled and record target **RPO** (daily: ≤24h; PITR: ≤2min) and **RTO** (≤60min).
- **Storage bucket backups (`e-institute-files`)**: Supabase Postgres backups do **not** include physical Storage blobs. Schedule separate encrypted object sync to off-site cold storage (e.g. S3/R2/GCS) using a least-privilege service credential stored strictly in CI/vault secrets.
- **Credential protection**: Never commit `SUPABASE_DB_URL`, `SUPABASE_SERVICE_ROLE_KEY`, or dump files to Git.

## 2. Isolated Staging Restore Drill (Never Overwrite Production)
1. Provision a fresh isolated staging Supabase project or local Postgres instance.
2. Restore latest backup snapshot (or encrypted `pg_dump --format=custom` archive via `pg_restore --no-owner --no-privileges`).
3. Verify row counts for core tables (`profiles`, `branches`, `students`, `faculty`, `hods`, `theory_attendance_sessions`, `practical_submissions`).
4. Verify RLS enabled flags and core helper RPCs before signing off.
5. Delete temporary decrypted dump files immediately after verification.

## 3. Application Deployment Rollback (Vercel)
- **Health endpoint**: `GET /api/health` returns HTTP `200` (`{ "ok": true }`) when `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are configured, else HTTP `503`.
- **Instant rollback (no rebuild)**:
  - Dashboard: Vercel Project → Deployments → select last known-good Ready deployment → **Promote to Production** / **Instant Rollback**.
  - CLI: `vercel rollback <deployment-url-or-id> --yes` (requires `VERCEL_TOKEN`).
- **CI gate**: `.github/workflows/ci-and-deploy-check.yml` blocks bad builds before deploy and probes `PROD_HEALTH_URL` post-push when configured.

## 4. Database Migration Rollback Policy (Separate from App Rollback)
- Treat database migrations strictly separately from Vercel frontend rollbacks.
- **Prefer additive forward-fix migrations** (`CREATE OR REPLACE`, nullable columns, feature-flagged RPCs) over destructive down-migrations.
- Never automatically execute destructive `-- ROLLBACK SQL` against production without:
  1. Verified fresh pre-change backup snapshot.
  2. Impact audit confirming zero live user data loss.
  3. Explicit owner approval.
