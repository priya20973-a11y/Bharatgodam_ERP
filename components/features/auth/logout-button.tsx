'use client';

import { signOut } from 'next-auth/react';
import { LogOut } from 'lucide-react';
import { useState } from 'react';
import { clearAuthSnapshots } from '@/lib/offline-db';
import { markExplicitlyLoggedOut } from '@/lib/offline-auth-state';

export default function LogoutButton({ iconOnly = false }: { iconOnly?: boolean }) {
  const [logoutError, setLogoutError] = useState<string>();

  const handleLogout = async () => {
    setLogoutError(undefined);
    try {
      await markExplicitlyLoggedOut();
    } catch (error) {
      console.error('Unable to persist the logged-out state:', error);
      setLogoutError('Logout could not be saved on this device. Check browser storage and try again.');
      return;
    }

    try {
      await clearAuthSnapshots();
    } catch (error) {
      console.error('Unable to clear saved offline authorization:', error);
    }

    try {
      await signOut({ redirect: false });
    } catch (error) {
      console.error('Unable to invalidate the server session during logout:', error);
    }
    window.location.replace('/');
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleLogout()}
        aria-label="Sign Out"
        title={iconOnly ? 'Sign Out' : undefined}
        className={iconOnly
          ? 'flex h-10 w-10 items-center justify-center rounded-lg text-red-400 transition-colors hover:bg-slate-800 hover:text-red-300'
          : 'flex items-center gap-2 font-medium text-red-600 hover:text-red-700'}
      >
        <LogOut className="h-4 w-4" />
        {!iconOnly && 'Sign Out'}
      </button>
      {logoutError && <p role="alert" className="text-sm text-red-700">{logoutError}</p>}
    </>
  );
}
