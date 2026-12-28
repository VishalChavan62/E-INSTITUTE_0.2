// Zero-dependency Vercel Serverless health check endpoint: GET /api/health
// Reports deployment readiness without exposing secrets, keys, or internal stack traces.
export default function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.status(405).json({ ok: false, error: 'Method not allowed' });
    return;
  }

  const hasUrl = Boolean(process.env.VITE_SUPABASE_URL && process.env.VITE_SUPABASE_URL.trim());
  const hasAnonKey = Boolean(
    process.env.VITE_SUPABASE_ANON_KEY && process.env.VITE_SUPABASE_ANON_KEY.trim()
  );

  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (!hasUrl || !hasAnonKey) {
    res.status(503).json({
      ok: false,
      status: 'degraded',
      service: 'e-institute-web',
      timestamp: new Date().toISOString(),
    });
    return;
  }

  res.status(200).json({
    ok: true,
    status: 'healthy',
    service: 'e-institute-web',
    commit: process.env.VERCEL_GIT_COMMIT_SHA ? process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7) : 'local',
    timestamp: new Date().toISOString(),
  });
}
