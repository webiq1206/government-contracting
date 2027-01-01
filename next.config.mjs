/** @type {import('next').NextConfig} */
const nextConfig = {
  generateBuildId: async () => {
    try { return JSON.parse(process.env.BROSTCO_COMPILED_BUILD||"").buildId; }
    catch { return null; }
  },
  reactStrictMode: true,
  distDir: process.env.BROSTCO_BUILD_DIR || ".next",
  // Cloud Run / Replit builds have flaky webpack WASM (xxhash64) init. Prefer
  // Node's sha256 hasher, and keep the build on the main thread so a worker
  // crash cannot surface as Hash.update(undefined).
  webpack: (config, { webpack }) => {
    config.plugins.push(new webpack.DefinePlugin({
      __BROSTCO_COMPILED_BUILD__:JSON.stringify(process.env.BROSTCO_COMPILED_BUILD||""),
      __BROSTCO_WORKER_SOURCE_REVISION__:JSON.stringify(""),
      __BROSTCO_WORKER_ARTIFACT__:JSON.stringify(""),
    }));
    // Optional for disk-constrained verification environments. Default builds
    // retain their cache; this changes no application behavior or type checks.
    if (process.env.BROSTCO_BUILD_NO_CACHE === "1") config.cache = false;
    config.output.hashFunction = "sha256";
    config.output.hashDigest = "hex";
    return config;
  },
  experimental: {
    webpackBuildWorker: false,
    // Keep production builds within Replit and review-runner memory limits.
    cpus: 2,
  },
  // Keep server-only dependencies external to route bundles.
  serverExternalPackages: [
    "pg",
    "pg-boss",
    "bullmq",
    "ioredis",
    "playwright",
    "twilio",
    "googleapis",
    "@anthropic-ai/sdk",
    "stripe",
    "pdf-lib",
    "docx",
    "unpdf",
  ],
  eslint: {
    // Lint is run explicitly; do not fail production builds on lint warnings.
    ignoreDuringBuilds: true,
  },
  typescript: {
    /*
     * Off by default: `next build` type-checks, everywhere.
     *
     * The one exception is a deploy builder too memory-starved to run tsc
     * over this codebase (Replit's builder caps Node's heap near 2GB and the
     * check needs more; the build dies at "Checking validity of types" with
     * a heap OOM). Every commit is already type-checked twice before it can
     * deploy, `npm run typecheck` and a full `next build` both run in CI, so
     * on such a builder the in-build check is a redundant third pass. Set
     * DEPLOY_SKIP_TYPECHECK=1 on the deployment only, never locally and
     * never in CI, and prefer raising the heap (see .replit) when the
     * builder allows it.
     */
    ignoreBuildErrors: process.env.DEPLOY_SKIP_TYPECHECK === "1",
  },
  // Baseline security headers. Deliberately not a full CSP: that needs a
  // tested allowlist (Next inline runtime, Google Fonts, Stripe redirects)
  // and an untested CSP shipped at launch breaks pages in ways a missing one
  // does not. These four are safe everywhere and cover the common cases:
  // clickjacking, MIME sniffing, referrer leakage to third parties, and
  // never-needed browser capabilities.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // HSTS: once a browser has seen this, it refuses to talk to the
          // domain over plain HTTP for two years, closing the SSL-strip
          // downgrade window. Safe because the app is HTTPS-only in
          // production; harmless on localhost (browsers ignore HSTS without
          // TLS). includeSubDomains + preload so app.* and the apex are both
          // covered. Cheap to add, and the one security header most worth
          // having for a platform holding billing and gov-contracting data.
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
        ],
      },
    ];
  },
  // /pricing is the live pricing page and the address partner outreach uses.
  // /pricing-guide is the former URL. statusCode 301 keeps that older path
  // from competing with /pricing. This source is only the exact path, so
  // /pricing and /api/opportunities/[id]/pricing stay themselves.
  // Next strips a trailing slash with its own earlier permanent redirect,
  // so /pricing-guide/ becomes /pricing-guide and then this rule. Query
  // strings carry across.
  async redirects() {
    return [
      {
        source: "/pricing-guide",
        destination: "/pricing",
        statusCode: 301,
      },
    ];
  },
};

export default nextConfig;
