export const LOGGED_OUT_STORAGE_KEY = 'bharatgodam-auth-logged-out';
export const AUTH_CACHE_NAME = 'bharatgodam-auth-v8';
export const LOGGED_OUT_CACHE_URL = '/__bharatgodam_logged_out__';

export function isExplicitlyLoggedOut(): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(LOGGED_OUT_STORAGE_KEY) === 'true';
}

export async function markExplicitlyLoggedOut(): Promise<void> {
  window.localStorage.setItem(LOGGED_OUT_STORAGE_KEY, 'true');
  window.dispatchEvent(new Event('auth-state-changed'));
  if (typeof caches !== 'undefined') {
    const authCache = await caches.open(AUTH_CACHE_NAME);
    const sessionUrl = new URL('/api/auth/session', window.location.origin);
    await authCache.delete(sessionUrl);
    await authCache.put(
      new URL(LOGGED_OUT_CACHE_URL, window.location.origin),
      new Response('logged-out', { headers: { 'Content-Type': 'text/plain' } }),
    );
  }
}

export async function clearExplicitLogoutState(): Promise<void> {
  const authCache = await caches.open(AUTH_CACHE_NAME);
  await authCache.delete(new URL(LOGGED_OUT_CACHE_URL, window.location.origin));
  window.localStorage.removeItem(LOGGED_OUT_STORAGE_KEY);
  window.dispatchEvent(new Event('auth-state-changed'));
}