function parseOrigin(candidate?: string | null): string | null {
  if (!candidate) return null;
  try {
    return new URL(candidate.trim()).origin;
  } catch {
    return null;
  }
}

export function isTrustedRequestOrigin(request: Request): boolean {
  const originHeader = request.headers.get('origin');
  const requestOrigin = parseOrigin(originHeader);
  if (!requestOrigin) return false;

  const trustedOrigins = new Set<string>();
  const addOrigin = (candidate?: string | null) => {
    const parsed = parseOrigin(candidate);
    if (parsed) trustedOrigins.add(parsed);
  };

  addOrigin(process.env.NEXTAUTH_URL);
  addOrigin(process.env.NEXT_PUBLIC_APP_URL);
  addOrigin(process.env.APP_URL);
  if (process.env.VERCEL_URL) addOrigin(`https://${process.env.VERCEL_URL}`);
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    addOrigin(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`);
  }
  if (process.env.ALLOWED_ORIGINS) {
    for (const entry of process.env.ALLOWED_ORIGINS.split(',')) {
      addOrigin(entry);
    }
  }

  const requestUrlOrigin = parseOrigin(request.url);
  if (requestUrlOrigin) trustedOrigins.add(requestUrlOrigin);

  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const urlProto = requestUrlOrigin ? new URL(requestUrlOrigin).protocol.replace(':', '') : 'https';
  const proto = forwardedProto || urlProto;

  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  if (forwardedHost) addOrigin(`${proto}://${forwardedHost}`);

  const host = request.headers.get('host')?.split(',')[0]?.trim();
  if (host) addOrigin(`${proto}://${host}`);

  return trustedOrigins.has(requestOrigin);
}
