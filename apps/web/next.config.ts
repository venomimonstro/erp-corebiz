import type { NextConfig } from "next";

// The public storefront and forms use a same-origin API path even on a
// tenant's custom domain. The upstream is configured by the deployment
// operator; never derive it from an incoming Host or user-controlled URL.
const apiUpstream = (
  process.env.COREBIZ_API_PROXY_ORIGIN ?? "http://127.0.0.1:4000"
).replace(/\/$/, "");

const browserHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(self)" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  {
    key: "Content-Security-Policy",
    value: "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'; upgrade-insecure-requests"
  }
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: browserHeaders }];
  },
  async rewrites() {
    return [
      {
        source: "/api/v1/:path*",
        destination: apiUpstream + "/api/v1/:path*"
      }
    ];
  }
};

export default nextConfig;
