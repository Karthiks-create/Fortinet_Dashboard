/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ['pptxgenjs'],
  // Ledgers, snapshots and recorded data never become part of a build.
  outputFileTracingExcludes: { '/*': ['./data/**/*', './.env*'] },
  // Files read at run time; serverless bundles contain only what is listed or imported.
  outputFileTracingIncludes: { '/': ['./config/clients/*.json'], '/api/**': ['./config/clients/*.json'], '/api/export/pptx': ['./public/leadwalnut.png'] },
  async headers() {
    return [{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    ] }];
  },
};
module.exports = nextConfig;
