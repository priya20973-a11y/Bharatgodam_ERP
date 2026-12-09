'use client';

import { useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
let online = false;
let intervalId: number | undefined;
let isChecking = false;

function publishOnlineStatus(value: boolean) {
  if (online === value) return;
  online = value;
  listeners.forEach((listener) => listener());
}

function handleOnline() {
  void checkConnectivity();
}

function handleOffline() {
  publishOnlineStatus(false);
  void checkConnectivity();
}

function handleVisibilityChange() {
  if (document.visibilityState === 'visible') void checkConnectivity();
}

async function checkConnectivity() {
  if (isChecking) return;
  isChecking = true;
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 4_000);

  try {
    const response = await fetch('/api/connectivity', {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
    });
    publishOnlineStatus(response.ok);
  } catch {
    publishOnlineStatus(false);
  } finally {
    window.clearTimeout(timeoutId);
    isChecking = false;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  if (listeners.size === 1) {
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', checkConnectivity);
    window.addEventListener('pageshow', checkConnectivity);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    intervalId = window.setInterval(checkConnectivity, 5_000);
    void checkConnectivity();
  }

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', checkConnectivity);
      window.removeEventListener('pageshow', checkConnectivity);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (intervalId !== undefined) {
        window.clearInterval(intervalId);
        intervalId = undefined;
      }
    }
  };
}

function getOnlineStatus() {
  return online;
}

export function useConnectivityStatus() {
  return useSyncExternalStore(subscribe, getOnlineStatus, () => true);
}
