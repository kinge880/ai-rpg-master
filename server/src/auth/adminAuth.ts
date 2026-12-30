export function isLoopbackAddress(ip?: string): boolean {
  if (!ip) return false;
  const clean = ip.trim().toLowerCase();
  return clean === '127.0.0.1' || clean === '::1' || clean === '::ffff:127.0.0.1';
}

export function resolveAdminToken(override?: string): string {
  const fromOverride = override?.trim();
  if (fromOverride) return fromOverride;
  const fromEnv = (process.env.ADMIN_PIN || process.env.ADMIN_TOKEN || '').trim();
  return fromEnv || 'mestre2026';
}

export function isAdminRequestAuthorized(params: {
  ip?: string;
  headerToken?: string;
  forwardedFor?: string;
  expectedToken: string;
  requireLocalAuth?: boolean;
}): boolean {
  const token = (params.headerToken || '').trim();
  if (token && token === params.expectedToken) {
    return true;
  }
  if (!params.requireLocalAuth && !params.forwardedFor && isLoopbackAddress(params.ip)) {
    return true;
  }
  return false;
}
