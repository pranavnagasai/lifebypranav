import type { NextConfig } from 'next'
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants'

// skipTrailingSlashRedirect: without it Vercel answers /api/... with a redirect to /api/.../
// before the rewrite to the API, and every request fails. Pages are still linked with the slash.
const base: NextConfig = { reactStrictMode: true, trailingSlash: true, skipTrailingSlashRedirect: true, devIndicators: false }

// Production is plain static files, used by both Vercel and the Android app.
// In development, /api is proxied to FastAPI so the session cookie is same-origin.
export default (phase: string): NextConfig =>
  phase === PHASE_DEVELOPMENT_SERVER
    ? {
        ...base,
        rewrites: async () => [{ source: '/api/:path*', destination: `${process.env.API_ORIGIN ?? 'http://127.0.0.1:8000'}/api/:path*` }],
      }
    : { ...base, output: 'export', images: { unoptimized: true } }
