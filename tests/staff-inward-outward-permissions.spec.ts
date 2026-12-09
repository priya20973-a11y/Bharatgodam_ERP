import { expect, test } from '@playwright/test';
import type { Session } from 'next-auth';
import { hasPermission } from '../lib/permissions';

function buildSession(overrides: Record<string, unknown>): Session {
  return {
    expires: new Date(Date.now() + 60_000).toISOString(),
    user: {
      id: 'wsp-1',
      email: 'user@example.test',
      role: 'WSP',
      ...overrides,
    } as Session['user'],
  };
}

test.describe('Staff Inward & Outward permissions', () => {
  test('grants full Inward and Outward Add, Edit, Delete, Post permissions to WSP and Admin', () => {
    const wspSession = buildSession({ role: 'WSP', isStaff: false });
    const adminSession = buildSession({ role: 'ADMIN' });

    for (const session of [wspSession, adminSession]) {
      for (const mod of ['inward', 'outward'] as const) {
        for (const action of ['view', 'create', 'edit', 'delete', 'post'] as const) {
          expect(hasPermission(session, mod, action)).toBe(true);
        }
      }
      expect(hasPermission(session, 'inward', 'resolve')).toBe(true);
      expect(hasPermission(session, 'staff', 'view')).toBe(true);
    }
  });

  test('enforces each Inward and Outward permission individually for Staff', () => {
    const staffSession = buildSession({
      role: 'WSP',
      isStaff: true,
      staffId: 'staff-1',
      permissions: {
        inward: {
          view: true,
          create: true,
          edit: false,
          delete: false,
          post: true,
          resolve: true,
        },
        outward: {
          view: true,
          create: false,
          edit: true,
          delete: true,
          post: false,
        },
      },
    });

    expect(hasPermission(staffSession, 'inward', 'view')).toBe(true);
    expect(hasPermission(staffSession, 'inward', 'create')).toBe(true);
    expect(hasPermission(staffSession, 'inward', 'edit')).toBe(false);
    expect(hasPermission(staffSession, 'inward', 'delete')).toBe(false);
    expect(hasPermission(staffSession, 'inward', 'post')).toBe(true);
    expect(hasPermission(staffSession, 'inward', 'resolve')).toBe(true);

    expect(hasPermission(staffSession, 'outward', 'view')).toBe(true);
    expect(hasPermission(staffSession, 'outward', 'create')).toBe(false);
    expect(hasPermission(staffSession, 'outward', 'edit')).toBe(true);
    expect(hasPermission(staffSession, 'outward', 'delete')).toBe(true);
    expect(hasPermission(staffSession, 'outward', 'post')).toBe(false);
    expect(hasPermission(staffSession, 'outward', 'resolve')).toBe(false);

    // Staff cannot access staff management
    expect(hasPermission(staffSession, 'staff', 'view')).toBe(false);
  });

  test('allows inward resolve ONLY when explicitly true for Staff', () => {
    const uncheckedStaff = buildSession({
      role: 'WSP',
      isStaff: true,
      staffId: 'staff-unchecked',
      permissions: { inward: { view: true, edit: true, resolve: false } },
    });
    const missingResolveStaff = buildSession({
      role: 'WSP',
      isStaff: true,
      staffId: 'staff-missing',
      permissions: { inward: { view: true, edit: true } },
    });
    const nonBooleanStaff = buildSession({
      role: 'WSP',
      isStaff: true,
      staffId: 'staff-string',
      permissions: { inward: { view: true, resolve: 'true' } },
    });
    const checkedStaff = buildSession({
      role: 'WSP',
      isStaff: true,
      staffId: 'staff-checked',
      permissions: { inward: { view: true, resolve: true } },
    });

    expect(hasPermission(uncheckedStaff, 'inward', 'resolve')).toBe(false);
    expect(hasPermission(missingResolveStaff, 'inward', 'resolve')).toBe(false);
    expect(hasPermission(nonBooleanStaff, 'inward', 'resolve')).toBe(false);
    expect(hasPermission(checkedStaff, 'inward', 'resolve')).toBe(true);
  });

  test('denies all actions when Staff permissions are empty or missing', () => {
    const staffSession = buildSession({
      role: 'WSP',
      isStaff: true,
      staffId: 'staff-2',
      permissions: {},
    });

    for (const mod of ['inward', 'outward'] as const) {
      for (const action of ['view', 'create', 'edit', 'delete', 'post', 'resolve'] as const) {
        expect(hasPermission(staffSession, mod, action)).toBe(false);
      }
    }
  });
});
