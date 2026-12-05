import type { NextFunction, Request, Response } from "express";

const PRIVATE_API = [
  /^\/api\/v1\/auth(?:\/|$)/,
  /^\/api\/v1\/billing(?:\/|$)/,
  /^\/api\/v1\/payments\/saas(?:\/|$)/,
  /^\/api\/v1\/platform-operations(?:\/|$)/,
  /^\/api\/v1\/data-management(?:\/|$)/,
  /^\/api\/v1\/support(?:\/|$)/
];

export function securityHeadersMiddleware(
  request: Request,
  response: Response,
  next: NextFunction
): void {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=()"
  );
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  );
  response.setHeader("Cross-Origin-Resource-Policy", "same-site");
  response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  response.setHeader("X-Permitted-Cross-Domain-Policies", "none");

  const path=(request.originalUrl||request.url||"").split("?")[0]!;
  if(PRIVATE_API.some(pattern=>pattern.test(path))){
    response.setHeader("Cache-Control","no-store, private");
    response.setHeader("Pragma","no-cache");
  }

  next();
}
