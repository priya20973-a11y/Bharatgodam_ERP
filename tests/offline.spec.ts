import { expect, test, type Page } from '@playwright/test';
import { normalizeInwardStackLocations } from '../lib/cold-inward-form-prefill';
import { getInwardStackEntryMode, resolveColdInwardStackQr } from '../lib/cold-inward-stack-qr';
import {
  getUniqueInwardStacks,
  isSingleStackAllocMatch,
  parseStackQrString,
} from '../lib/utils/stack-qr-parser';

const userId = 'offline-test-user';

test('matches stack QR chamber numbers and stable stack keys across display labels', () => {
  const warehouse = { _id: 'warehouse-1', name: 'Test Warehouse' };
  const inward = {
    warehouseId: warehouse,
    availableAllocations: [{
      chamberName: 'North Chamber',
      chamberNo: 1,
      floorNo: 1,
      stackNo: 2,
    }],
  };
  const [stack] = getUniqueInwardStacks(inward);
  const scanned = parseStackQrString('/cold/stack/warehouse-1/1/1/2');

  expect(stack.key).toBe('1_1_2');
  expect(scanned && isSingleStackAllocMatch(scanned, stack, warehouse)).toBe(true);
  expect(scanned && isSingleStackAllocMatch(
    { ...scanned, stack: '3' },
    stack,
    warehouse,
  )).toBe(false);
  expect(scanned && isSingleStackAllocMatch(
    { ...scanned, warehouseId: 'warehouse-2' },
    stack,
    warehouse,
  )).toBe(false);
});

test('normalizes synchronized inward stack locations to form option values', () => {
  const [stack] = normalizeInwardStackLocations(
    [{
      chamberNo: 1,
      chamberName: 'Chamber 1',
      floorNo: 2,
      stackNo: 3,
      allocatedWeight: 100,
    }],
    {
      chambers: [{
        chamberNo: 1,
        name: 'Chamber A',
        floors: [{
          floorNo: 2,
          name: 'Floor A',
          stacks: [{ stackNo: 3, name: 'Rack 3' }],
        }],
      }],
    },
  );

  expect(stack.chamberNo).toBe('Chamber A');
  expect(stack.floorNo).toBe('Floor A');
  expect(stack.stackNo).toBe('3');
  expect(stack.allocatedWeight).toBe(100);
});

test('resolves a Stack QR against cached warehouse locations and restores its saved entry mode', () => {
  const result = resolveColdInwardStackQr(
    'Chamber:C1 | Floor:Floor 1 | Stack:1',
    {
      _id: 'warehouse-1',
      name: 'Test Warehouse',
      chambers: [{
        chamberNo: 1,
        name: 'C1',
        floors: [{
          floorNo: 1,
          name: 'Floor 1',
          stacks: [{ stackNo: 1, name: 'Stack 1' }],
        }],
      }],
    },
  );

  expect(result).toMatchObject({
    success: true,
    chamberNo: 'C1',
    floorNo: 'Floor 1',
    stackNo: '1',
  });
  expect(resolveColdInwardStackQr('WH-OTHER/C1/1/1', {
    _id: 'warehouse-1',
    name: 'Test Warehouse',
    chambers: [],
  })).toMatchObject({
    success: false,
    error: expect.stringContaining('Belongs to warehouse "WH-OTHER"'),
  });
  expect(getInwardStackEntryMode({
    stackEntryMode: 'SCAN_QR',
    clients: [{ stacks: [{ stackQrText: 'Chamber:C1 | Floor:Floor 1 | Stack:1' }] }],
  })).toBe('SCAN_QR');
  expect(getInwardStackEntryMode({ stackEntryMode: 'MANUAL' })).toBe('MANUAL');
  expect(getInwardStackEntryMode({ clients: [] })).toBe('MANUAL');
});

const offlineData = {
  auth: {
    userId,
    email: 'offline@example.test',
    fullName: 'Offline Test User',
    role: 'ADMIN',
    storagePlan: 'COLD',
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    updatedAt: new Date().toISOString(),
  },
  warehouses: [{
    _id: 'warehouse-1',
    name: 'Test Warehouse',
    chambers: [{
      name: 'C1',
      chamberNo: 1,
      floors: [{
        name: 'Floor 1',
        floorNo: 1,
        stacks: [
          { name: 'Stack 1', stackNo: 1 },
          { name: 'Stack 2', stackNo: 2 },
        ],
      }],
    }],
  }],
  clients: [{ _id: 'client-1', name: 'Test Farmer', clientType: 'FARMER', commodityIds: ['commodity-1'] }],
  commodities: [{ _id: 'commodity-1', name: 'Test Wheat', unit: 'KG' }],
  inwards: [{
    _id: 'inward-1',
    qrId: 'test-rack-qr',
    lotNo: 'LOT-1',
    quantityKg: 500,
    bagsCount: 50,
    clientId: { _id: 'client-1', name: 'Test Farmer' },
    commodityId: { _id: 'commodity-1', name: 'Test Wheat', unit: 'KG' },
    warehouseId: { _id: 'warehouse-1', name: 'Test Warehouse' },
    stackAllocations: [{
      chamberName: 'C1',
      chamberNo: 1,
      floorNo: 1,
      stackNo: 1,
      allocatedWeight: 500,
      bagsCount: 50,
    }],
  }],
  outwardStock: [{
    ownerId: 'client-1',
    isWarehouse: false,
    inwards: [{
      _id: 'inward-1',
      uniqueKey: 'inward-1',
      _offlineOwnerId: 'client-1',
      qrId: 'test-rack-qr',
      lotNo: 'LOT-1',
      receiptNumber: 'RECEIPT-1',
      quantityKg: 500,
      remainingQuantityKg: 500,
      availableQty: 500,
      bagsCount: 50,
      clientId: { _id: 'client-1', name: 'Test Farmer' },
      commodityId: { _id: 'commodity-1', name: 'Test Wheat', unit: 'KG' },
      warehouseId: { _id: 'warehouse-1', name: 'Test Warehouse' },
      availableAllocations: [
        {
          chamberName: 'C1',
          chamberNo: 1,
          floorNo: 1,
          stackNo: 1,
          allocatedWeight: 300,
          availableQty: 300,
          bagsCount: 30,
        },
        {
          chamberName: 'C1',
          chamberNo: 1,
          floorNo: 1,
          stackNo: 2,
          allocatedWeight: 200,
          availableQty: 200,
          bagsCount: 20,
        },
      ],
    }],
  }],
};

interface MockSharedDraft {
  transactionId: string;
  type: 'COLD_INWARD' | 'COLD_OUTWARD';
  payload: Record<string, unknown>;
  status: 'DRAFT' | 'CONFLICT';
  revision: number;
  createdAt: string;
  updatedAt: string;
  conflictGroupIds?: string[];
}

async function mockSharedDraftApi(
  page: Page,
  drafts: MockSharedDraft[],
  submittedTransactionIds: string[] = [],
  pendingStates: Array<{
    transactionId: string;
    type: MockSharedDraft['type'];
    status: 'PENDING' | 'SYNCING' | 'FAILED';
    deviceId: string;
    warehouseId?: string;
    createdAt: string;
    updatedAt: string;
  }> = [],
  deletedTransactionIds: string[] = [],
  metadataFailures?: { remaining: number; attempts?: number },
  conflictOnUpload: Set<string> = new Set(),
  bootstrapFailures: { remaining: number } = { remaining: 0 },
) {
  await page.route('**/api/auth/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        user: { id: userId, email: offlineData.auth.email, role: 'ADMIN' },
        expires: offlineData.auth.expiresAt,
      }),
    });
  });
  await page.route('**/api/offline/bootstrap', async (route) => {
    if (bootstrapFailures.remaining > 0) {
      bootstrapFailures.remaining -= 1;
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Offline data is temporarily unavailable.' }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        userId,
        warehouses: offlineData.warehouses,
        clients: offlineData.clients,
        commodities: offlineData.commodities,
        inwards: offlineData.inwards,
        outwardStock: offlineData.outwardStock,
      }),
    });
  });
  await page.route('**/api/offline/drafts', async (route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      if (drafts.some((draft) => conflictOnUpload.has(draft.transactionId))) {
        const conflictGroupIds = ['mock-duplicate-lot'];
        drafts.forEach((draft) => {
          if (draft.type === 'COLD_INWARD') {
            draft.status = 'CONFLICT';
            draft.conflictGroupIds = conflictGroupIds;
          }
        });
      }
      const activeDrafts = drafts.filter((draft) =>
        !submittedTransactionIds.includes(draft.transactionId) &&
        !deletedTransactionIds.includes(draft.transactionId),
      );
      const activePending = pendingStates.filter((state) =>
        !submittedTransactionIds.includes(state.transactionId) &&
        !deletedTransactionIds.includes(state.transactionId),
      );
      const countsForType = (type: MockSharedDraft['type']) => {
        const typeDrafts = activeDrafts.filter((draft) => draft.type === type);
        const typePending = activePending.filter((state) => state.type === type);
        const draftIds = new Set(typeDrafts.map((draft) => draft.transactionId));
        const pendingIds = new Set(typePending.map((state) => state.transactionId));
        const allIds = new Set([...draftIds, ...pendingIds]);
        return {
          all: allIds.size,
          drafts: new Set([
            ...draftIds,
            ...Array.from(pendingIds).filter((id) => !draftIds.has(id)),
          ]).size,
          pending: pendingIds.size,
          synced: Array.from(draftIds).filter((id) => !pendingIds.has(id)).length,
          conflicts: typeDrafts.filter((draft) => draft.status === 'CONFLICT').length,
        };
      };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          allowedTypes: ['COLD_INWARD', 'COLD_OUTWARD'],
          drafts: activeDrafts,
          pendingSyncStates: activePending,
          submittedTransactionIds,
          deletedTransactionIds,
          countsByType: {
            COLD_INWARD: countsForType('COLD_INWARD'),
            COLD_OUTWARD: countsForType('COLD_OUTWARD'),
          },
        }),
      });
      return;
    }

    const body = request.postDataJSON() as {
      transactionId: string;
      type?: MockSharedDraft['type'];
      payload?: Record<string, unknown>;
      expectedRevision?: number;
      states?: Array<{
        transactionId: string;
        type: MockSharedDraft['type'];
        status: 'PENDING' | 'SYNCING' | 'FAILED' | 'DELETED';
        deviceId: string;
        warehouseId?: string;
      }>;
    };
    if (request.method() === 'POST') {
      if (metadataFailures) {
        metadataFailures.attempts = (metadataFailures.attempts || 0) + 1;
      }
      if (metadataFailures && metadataFailures.remaining > 0) {
        metadataFailures.remaining -= 1;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Temporary metadata sync failure.' }),
        });
        return;
      }
      for (const state of body.states || []) {
        if (state.status === 'DELETED') {
          if (!deletedTransactionIds.includes(state.transactionId)) {
            deletedTransactionIds.push(state.transactionId);
          }
          const index = pendingStates.findIndex((entry) => entry.transactionId === state.transactionId);
          if (index >= 0) pendingStates.splice(index, 1);
          continue;
        }
        if (deletedTransactionIds.includes(state.transactionId)) continue;
        const now = new Date().toISOString();
        const existing = pendingStates.find((entry) => entry.transactionId === state.transactionId);
        const saved = {
          ...state,
          status: state.status as 'PENDING' | 'SYNCING' | 'FAILED',
          createdAt: existing?.createdAt || now,
          updatedAt: now,
        };
        if (existing) pendingStates[pendingStates.indexOf(existing)] = saved;
        else pendingStates.push(saved);
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true }),
      });
      return;
    }
    if (request.method() === 'DELETE') {
      const index = drafts.findIndex((draft) => draft.transactionId === body.transactionId);
      if (index >= 0) drafts.splice(index, 1);
      const pendingIndex = pendingStates.findIndex((entry) => entry.transactionId === body.transactionId);
      if (pendingIndex >= 0) pendingStates.splice(pendingIndex, 1);
      if (!deletedTransactionIds.includes(body.transactionId)) deletedTransactionIds.push(body.transactionId);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true }),
      });
      return;
    }

    const existing = drafts.find((draft) => draft.transactionId === body.transactionId);
    const samePayload = existing &&
      JSON.stringify(body.payload) === JSON.stringify(existing.payload);
    if (existing && !samePayload && body.expectedRevision !== existing.revision) {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Revision conflict.' }),
      });
      return;
    }
    if (existing && samePayload) {
      if (conflictOnUpload.has(existing.transactionId)) {
        const conflictGroupIds = ['mock-duplicate-lot'];
        existing.status = 'CONFLICT';
        existing.conflictGroupIds = conflictGroupIds;
        drafts.forEach((draft) => {
          if (draft.transactionId !== existing.transactionId) {
            draft.status = 'CONFLICT';
            draft.conflictGroupIds = conflictGroupIds;
          }
        });
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, draft: existing }),
      });
      return;
    }
    const now = new Date().toISOString();
    let saved: MockSharedDraft = existing
      ? { ...existing, payload: body.payload || {}, revision: existing.revision + 1, updatedAt: now }
      : {
        transactionId: body.transactionId,
        type: body.type || 'COLD_INWARD',
        payload: body.payload || {},
        status: 'DRAFT',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      };
    if (conflictOnUpload.has(saved.transactionId)) {
      const conflictGroupIds = ['mock-duplicate-lot'];
      saved = { ...saved, status: 'CONFLICT', conflictGroupIds };
      drafts.forEach((draft) => {
      if (draft.transactionId !== saved.transactionId) {
        draft.status = 'CONFLICT';
        draft.conflictGroupIds = conflictGroupIds;
      }
      });
    }
    if (existing) drafts[drafts.indexOf(existing)] = saved;
    else drafts.push(saved);
    const pendingIndex = pendingStates.findIndex((entry) => entry.transactionId === body.transactionId);
    if (pendingIndex >= 0) pendingStates.splice(pendingIndex, 1);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, draft: saved }),
    });
  });
}

async function prepareAuthenticatedOfflinePage(page: Page) {
  await page.goto('/offline', { waitUntil: 'networkidle' });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await seedOfflineDatabase(page);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Cold storage offline workspace' })).toBeVisible();
}

async function seedOfflineDatabase(page: Page, data = offlineData) {
  await page.evaluate(async (data) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('bharatgodam-offline', 4);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('auth')) db.createObjectStore('auth', { keyPath: 'userId' });
        if (!db.objectStoreNames.contains('references')) {
          const references = db.createObjectStore('references', { keyPath: 'key' });
          references.createIndex('byUser', 'userId');
          references.createIndex('byUserAndKind', ['userId', 'kind']);
        }
        if (!db.objectStoreNames.contains('transactions')) {
          const transactions = db.createObjectStore('transactions', { keyPath: 'transactionId' });
          transactions.createIndex('byUser', 'userId');
          transactions.createIndex('byUserAndStatus', ['userId', 'status']);
          transactions.createIndex('byUserAndNextAttempt', ['userId', 'nextAttemptAt']);
        }
        if (!db.objectStoreNames.contains('resolutions')) {
          const resolutions = db.createObjectStore('resolutions', { keyPath: 'requestId' });
          resolutions.createIndex('byUser', 'userId');
          resolutions.createIndex('byUserAndNextAttempt', ['userId', 'nextAttemptAt']);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(['auth', 'references'], 'readwrite');
      transaction.objectStore('auth').put(data.auth);
      const references = transaction.objectStore('references');
      for (const [kind, values] of Object.entries({
        warehouses: data.warehouses,
        clients: data.clients,
        commodities: data.commodities,
        inwards: data.inwards,
        outwardStock: data.outwardStock,
      })) {
        values.forEach((value, index) => references.put({
          key: `${data.auth.userId}:${kind}:${index}`,
          userId: data.auth.userId,
          kind,
          value,
          updatedAt: new Date().toISOString(),
        }));
      }
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  }, data);
}

async function readOfflineTransactions(page: Page) {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('bharatgodam-offline', 4);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const entries = await new Promise<Array<{
      transactionId: string;
      userId: string;
      type: string;
      status: string;
      lastError?: string;
      payload: {
        common?: { truckNo?: string };
        truckNo?: string;
        clients?: Array<{
          stacks?: Array<{
            chamberName: string;
            chamberNo: number;
            floorNo: number;
            stackNo: number;
            stackQrText?: string;
            allocatedWeight: number;
            allocatedBags: number;
          }>;
        }>;
        stackEntryMode?: 'MANUAL' | 'SCAN_QR';
        items?: Array<{
          inwardId?: string;
          quantityKg?: number;
          bagsCount?: number;
          truckNo?: string;
          verifyStockWithQr?: boolean;
          verifiedStacks?: Record<string, boolean>;
        }>;
      };
    }>>((resolve, reject) => {
      const request = database.transaction('transactions').objectStore('transactions').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return entries;
  });
}

async function setOfflineDraftRetryAt(page: Page, transactionId: string, timestamp: string) {
  await page.evaluate(async ({ id, nextAttemptAt }) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('bharatgodam-offline', 4);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction('transactions', 'readwrite');
    const store = transaction.objectStore('transactions');
    const request = store.get(id);
    request.onsuccess = () => {
      if (!request.result) {
        transaction.abort();
        return;
      }
      store.put({ ...request.result, nextAttemptAt });
    };
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('Draft retry update aborted.'));
    });
    database.close();
  }, { id: transactionId, nextAttemptAt: timestamp });
}

async function openOfflineWorkspace(page: Page, data = offlineData) {
  await page.goto('/offline', { waitUntil: 'networkidle' });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await seedOfflineDatabase(page, data);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Cold storage offline workspace' })).toBeVisible();
  await expect(page.getByText(/Offline Test User|offline@example\.test/)).toBeVisible();
  await page.context().setOffline(true);
  await page.reload();
  await expect(page.getByText(/Offline Test User|offline@example\.test/)).toBeVisible();
}

async function scanCachedOutwardReceipt(page: Page, qrText = 'test-rack-qr') {
  const form = page.locator('form').last();
  await form.getByRole('button', { name: 'Scan Receipt QR' }).click();
  await page.getByPlaceholder('Scan or paste Receipt QR code text...').fill(qrText);
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
}

async function verifyOutwardStack(page: Page, stackNo: number) {
  const form = page.locator('form').first();
  await form.getByRole('button', { name: 'Scan Stack QR' }).first().click();
  const scanner = page.getByRole('dialog');
  await scanner.getByPlaceholder('Scan or paste QR code text...').fill(
    `/cold/stack/warehouse-1/1/1/${stackNo}`,
  );
  await scanner.getByRole('button', { name: 'Submit', exact: true }).click();
}

async function saveOfflineOutwardDraft(
  page: Page,
  truckNo: string,
  firstStackWeight: string,
  firstStackBags: string,
  secondStackWeight?: string,
  verifyStacks = false,
) {
  await scanCachedOutwardReceipt(page);
  const form = page.locator('form').first();
  await expect(form.getByLabel('Verify Stock with QR')).toBeVisible();
  if (verifyStacks) {
    await verifyOutwardStack(page, 1);
    await verifyOutwardStack(page, 2);
  } else {
    await form.getByLabel('Verify Stock with QR').uncheck();
  }
  if (secondStackWeight === undefined) {
    await form.getByLabel('Use stack 2').uncheck();
  } else {
    await form.getByLabel('Outward weight for stack 2').fill(secondStackWeight);
    await form.getByLabel('Large bags for stack 2').fill('1');
  }
  await form.getByPlaceholder('Enter Truck Number').fill(truckNo);
  await form.getByLabel('Outward weight for stack 1').fill(firstStackWeight);
  await form.getByLabel('Large bags for stack 1').fill(firstStackBags);
  await form.getByRole('button', { name: 'Save Outward Draft' }).click();
}

async function failOfflineTransactionWrites(page: Page) {
  await page.evaluate(() => {
    const originalTransaction = IDBDatabase.prototype.transaction;
    Object.defineProperty(IDBDatabase.prototype, 'transaction', {
      configurable: true,
      value: function (
        this: IDBDatabase,
        storeNames: string | string[],
        mode?: IDBTransactionMode,
        options?: IDBTransactionOptions,
      ) {
        const names = typeof storeNames === 'string' ? [storeNames] : Array.from(storeNames);
        if (mode === 'readwrite' && names.includes('transactions')) {
          throw new DOMException('Simulated storage failure', 'QuotaExceededError');
        }
        return originalTransaction.call(this, storeNames, mode, options);
      },
    });
  });
}

test.describe('Cold-storage offline workspace', () => {
  test('upgrades an existing device database without losing offline authorization', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const retainedTransactionId = 'c0d0e7bb-8c3a-40c3-8c74-6837c6f7a910';
    await page.evaluate(async ({ auth, transactionId }) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('bharatgodam-offline', 2);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore('auth', { keyPath: 'userId' });
          const references = db.createObjectStore('references', { keyPath: 'key' });
          references.createIndex('byUser', 'userId');
          references.createIndex('byUserAndKind', ['userId', 'kind']);
          const transactions = db.createObjectStore('transactions', { keyPath: 'transactionId' });
          transactions.createIndex('byUser', 'userId');
          transactions.createIndex('byUserAndStatus', ['userId', 'status']);
          transactions.createIndex('byUserAndNextAttempt', ['userId', 'nextAttemptAt']);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(['auth', 'transactions'], 'readwrite');
        transaction.objectStore('auth').put(auth);
        transaction.objectStore('transactions').put({
          transactionId,
          userId: auth.userId,
          type: 'COLD_INWARD',
          status: 'DRAFT',
          payload: { common: { truckNo: 'KEEP-ME' } },
        });
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
    }, { auth: offlineData.auth, transactionId: retainedTransactionId });

    await page.goto('/offline', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Cold storage offline workspace' })).toBeVisible();
    await expect(page.getByText('Offline Test User')).toBeVisible();
    await expect(page.getByText('Offline storage could not be opened on this device.')).toHaveCount(0);
    const upgradedDatabase = await page.evaluate(async (transactionId) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('bharatgodam-offline');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const transactionData = await new Promise<unknown>((resolve, reject) => {
        const request = database.transaction('transactions').objectStore('transactions').get(transactionId);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const version = database.version;
      database.close();
      return { version, transactionData };
    }, retainedTransactionId);
    expect(upgradedDatabase.version).toBe(4);
    expect(upgradedDatabase.transactionData).toMatchObject({
      transactionId: retainedTransactionId,
      payload: { common: { truckNo: 'KEEP-ME' } },
    });
  });

  test('opens the offline workspace from the PWA start URL without first visiting it online', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>((resolve) => {
          navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
        });
      }
    });
    await seedOfflineDatabase(page);
    await page.context().setOffline(true);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Cold storage offline workspace' })).toBeVisible();
    await expect(page.getByText(/Offline Test User|offline@example\.test/)).toBeVisible();
  });

  test('recognizes ERP connectivity when the browser still reports offline', async ({ page }) => {
    await mockSharedDraftApi(page, []);
    await openOfflineWorkspace(page);
    await page.context().setOffline(false);
    await expect(page.getByText('Online · 0 pending', { exact: true })).toBeVisible();

    await page.evaluate(() => {
      Object.defineProperty(Navigator.prototype, 'onLine', {
        configurable: true,
        get: () => false,
      });
      window.dispatchEvent(new Event('offline'));
    });

    await expect(page.getByText('Online · 0 pending', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back to Online ERP' })).toBeVisible();
  });

  test('loads inward controls after first online authorization on a new device', async ({ page }) => {
    await mockSharedDraftApi(page, []);
    await page.goto('/offline', { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('heading', { name: 'Cold storage offline workspace' })).toBeVisible();
    await expect(page.getByText('New inward (saved locally)')).toBeVisible();
    await expect(page.getByPlaceholder('Lot number')).toBeVisible();
    await expect(page.getByRole('option', { name: 'Test Warehouse' })).toBeAttached();
  });

  test('reports missing offline authorization instead of leaving the workspace loading', async ({ page }) => {
    await page.route('**/api/auth/session', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ user: null, expires: null }),
      });
    });
    await page.route('**/api/offline/bootstrap', (route) => route.abort());
    await page.goto('/offline', { waitUntil: 'domcontentloaded' });

    await expect(page.getByText(/This device has no saved offline authorization/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back to Online ERP' })).toBeVisible();
    await expect(page.getByText(/Loading this device's offline workspace/)).toHaveCount(0);
    await expect(page.getByText(/Offline diagnostics/)).toHaveCount(0);
    const savedDiagnostics = await page.evaluate(() =>
      localStorage.getItem('bharatgodam-offline-workspace-diagnostics'),
    );
    expect(savedDiagnostics || '').toContain('authorization-unavailable');
  });

  test('clearly reports an expired offline authorization', async ({ page }) => {
    await page.route('**/api/auth/session', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ user: null, expires: null }),
      });
    });
    await page.route('**/api/offline/bootstrap', (route) => route.abort());
    await page.goto('/offline', { waitUntil: 'networkidle' });
    await seedOfflineDatabase(page);
    await page.evaluate(async (userId) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('bharatgodam-offline', 4);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const transaction = database.transaction('auth', 'readwrite');
      const store = transaction.objectStore('auth');
      const request = store.get(userId);
      request.onsuccess = () => store.put({
        ...request.result,
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        updatedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
      });
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error || new Error('Authorization update aborted.'));
      });
      database.close();
    }, userId);
    await page.context().setOffline(true);
    await page.evaluate(() =>
      window.dispatchEvent(new Event('offline-workspace-data-updated')),
    );

    await expect(page.getByText(/offline authorization has expired/)).toBeVisible();
  });

  test('loads cached forms offline when the server session expires after a recent authorization save', async ({ page }) => {
    await openOfflineWorkspace(page);
    await page.evaluate(async (userId) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('bharatgodam-offline', 4);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const transaction = database.transaction('auth', 'readwrite');
      const store = transaction.objectStore('auth');
      const request = store.get(userId);
      request.onsuccess = () => store.put({
        ...request.result,
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        updatedAt: new Date().toISOString(),
      });
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error || new Error('Authorization update aborted.'));
      });
      database.close();
    }, userId);

    await page.reload();
    await expect(page.getByText('New inward (saved locally)')).toBeVisible();
    await expect(page.getByPlaceholder('Lot number')).toBeVisible();
    await page.getByRole('button', { name: 'Outward', exact: true }).click();
    await expect(page.locator('form').first().getByText('Select Lot Numbers...', { exact: true }))
      .toBeVisible();
  });

  test('requests persistent browser storage for offline PWA data', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: {
          persisted: async () => false,
          persist: async () => {
            window.sessionStorage.setItem('offline-storage-persist-request', 'granted');
            return true;
          },
        },
      });
    });
    await mockSharedDraftApi(page, []);
    await page.goto('/offline', { waitUntil: 'domcontentloaded' });

    await expect.poll(() => page.evaluate(() =>
      window.sessionStorage.getItem('offline-storage-persist-request'),
    )).toBe('granted');
  });

  test('bootstraps each device independently and loads both forms offline', async ({ browser }) => {
    const contextA = await browser.newContext({ baseURL: 'http://localhost:3100' });
    const contextB = await browser.newContext({ baseURL: 'http://localhost:3100' });
    try {
      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();
      await Promise.all([
        mockSharedDraftApi(pageA, []),
        mockSharedDraftApi(pageB, []),
      ]);
      await Promise.all([
        pageA.goto('/offline', { waitUntil: 'domcontentloaded' }),
        pageB.goto('/offline', { waitUntil: 'domcontentloaded' }),
      ]);

      for (const page of [pageA, pageB]) {
        await expect(page.getByRole('heading', { name: 'New inward (saved locally)' })).toBeVisible();
        await expect(page.getByRole('option', { name: 'Test Warehouse' })).toBeAttached();
        await expect(page.getByRole('option', { name: 'Test Farmer' })).toBeAttached();
        await expect(page.getByRole('option', { name: 'Test Wheat' })).toBeAttached();
      }

      const deviceBData = await pageB.evaluate(async () => {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('bharatgodam-offline');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const counts = await new Promise<Record<string, number>>((resolve, reject) => {
          const transaction = database.transaction(['auth', 'references'], 'readonly');
          const result: Record<string, number> = {};
          for (const name of ['auth', 'references']) {
            const request = transaction.objectStore(name).count();
            request.onsuccess = () => { result[name] = request.result; };
            request.onerror = () => reject(request.error);
          }
          transaction.oncomplete = () => resolve(result);
          transaction.onerror = () => reject(transaction.error);
        });
        database.close();
        return counts;
      });
      expect(deviceBData.auth).toBe(1);
      expect(deviceBData.references).toBeGreaterThan(0);

      const offlineDocumentCached = await pageB.evaluate(async () => {
        await navigator.serviceWorker.ready;
        if (!navigator.serviceWorker.controller) {
          await new Promise<void>((resolve) => {
            navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
          });
        }
        const controller = navigator.serviceWorker.controller;
        if (!controller) return false;
        const response = await new Promise<boolean>((resolve) => {
          const channel = new MessageChannel();
          channel.port1.onmessage = (event) => resolve(event.data?.type === 'APP_SHELL_CACHED');
          controller.postMessage(
            { type: 'CACHE_APP_SHELL', urls: ['/offline'] },
            [channel.port2],
          );
        });
        const offlineCache = await caches.open('bharatgodam-offline-v9');
        const staticCache = await caches.open('bharatgodam-static-v9');
        const cachedAssets = (await staticCache.keys()).map((request) => new URL(request.url).pathname);
        return response &&
          Boolean(await offlineCache.match(new URL('/offline', location.origin))) &&
          cachedAssets.some((path) => path.endsWith('.js')) &&
          cachedAssets.some((path) => path.endsWith('.css'));
      });
      expect(offlineDocumentCached).toBe(true);

      await contextB.setOffline(true);
      await pageB.reload({ waitUntil: 'domcontentloaded' });
      await expect(pageB.getByRole('heading', { name: 'New inward (saved locally)' })).toBeVisible();
      await pageB.getByRole('button', { name: 'Outward', exact: true }).click();
      await expect(pageB.getByRole('button', { name: 'Save Outward Draft' })).toBeVisible();
    } finally {
      await Promise.all([contextA.close(), contextB.close()]);
    }
  });

  test('opens Offline Workspace offline on Device B without visiting /offline online first, survives refresh, and syncs drafts across devices', async ({ browser }) => {
    const sharedDrafts: MockSharedDraft[] = [];
    const pendingStates: Array<{
      transactionId: string;
      type: MockSharedDraft['type'];
      status: 'PENDING' | 'SYNCING' | 'FAILED';
      deviceId: string;
      warehouseId?: string;
      createdAt: string;
      updatedAt: string;
    }> = [];
    const deletedTransactionIds: string[] = [];

    const contextA = await browser.newContext({ baseURL: 'http://localhost:3100' });
    const contextB = await browser.newContext({ baseURL: 'http://localhost:3100' });
    try {
      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();
      await Promise.all([
        mockSharedDraftApi(pageA, sharedDrafts, [], pendingStates, deletedTransactionIds),
        mockSharedDraftApi(pageB, sharedDrafts, [], pendingStates, deletedTransactionIds),
      ]);

      // Initialize Device A and Device B online on '/' without visiting '/offline' online first.
      await Promise.all([
        pageA.goto('/', { waitUntil: 'domcontentloaded' }),
        pageB.goto('/', { waitUntil: 'domcontentloaded' }),
      ]);

      for (const page of [pageA, pageB]) {
        await page.evaluate(async () => {
          await navigator.serviceWorker.ready;
          if (!navigator.serviceWorker.controller) {
            await new Promise<void>((resolve) => {
              navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
            });
          }
        });
        await expect.poll(async () => page.evaluate(async () => {
          const database = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open('bharatgodam-offline', 4);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          const counts = await new Promise<{ auth: number; references: number }>((resolve, reject) => {
            const tx = database.transaction(['auth', 'references'], 'readonly');
            let auth = 0;
            let references = 0;
            const authReq = tx.objectStore('auth').count();
            authReq.onsuccess = () => { auth = authReq.result; };
            const refReq = tx.objectStore('references').count();
            refReq.onsuccess = () => { references = refReq.result; };
            tx.oncomplete = () => resolve({ auth, references });
            tx.onerror = () => reject(tx.error);
          });
          database.close();
          const offlineCache = await caches.open('bharatgodam-offline-v9');
          const cachedOffline = Boolean(await offlineCache.match(new URL('/offline', location.origin)));
          return counts.auth > 0 && counts.references > 0 && cachedOffline;
        })).toBe(true);
      }

      // Disconnect both devices and open Offline Workspace on Device B via the OfflineRuntime link.
      await Promise.all([contextA.setOffline(true), contextB.setOffline(true)]);
      await expect(pageB.getByRole('link', { name: 'Open offline workspace' })).toBeVisible();
      await pageB.getByRole('link', { name: 'Open offline workspace' }).click();
      await pageA.goto('/offline', { waitUntil: 'domcontentloaded' });

      // Both devices must load forms offline without getting stuck on Loading.
      for (const page of [pageA, pageB]) {
        await expect(page.getByRole('heading', { name: 'New inward (saved locally)' })).toBeVisible();
        await expect(page.getByText(/Loading this device's offline workspace/)).toHaveCount(0);
      }

      // Refresh Device B while still offline and verify both Inward and Outward work.
      await pageB.reload({ waitUntil: 'domcontentloaded' });
      await expect(pageB.getByRole('heading', { name: 'New inward (saved locally)' })).toBeVisible();
      await pageB.getByRole('button', { name: 'Outward', exact: true }).click();
      await expect(pageB.getByRole('button', { name: 'Save Outward Draft' })).toBeVisible();
      await pageB.getByRole('button', { name: 'Inward', exact: true }).click();

      // Both devices create offline inward drafts independently while offline.
      const createDraft = async (page: Page, lot: string, truck: string) => {
        const form = page.locator('form').first();
        await form.locator('select').nth(0).selectOption('warehouse-1');
        await form.locator('select').nth(1).selectOption('client-1');
        await form.locator('select').nth(2).selectOption('commodity-1');
        await form.getByPlaceholder('Lot number').fill(lot);
        await form.getByPlaceholder('Truck number').fill(truck);
        await form.getByPlaceholder('Net weight (kg)').fill('100');
        await form.getByPlaceholder('Bags').fill('10');
        await form.locator('select').nth(3).selectOption('1');
        await form.locator('select').nth(4).selectOption('1');
        await form.locator('select').nth(5).selectOption('1');
        await form.getByRole('button', { name: 'Save inward offline' }).click();
        await expect(page.getByText('Saved transactions: 1')).toBeVisible();
      };

      await createDraft(pageA, 'DEV-A-LOT-1', 'DEV-A-TRUCK');
      await createDraft(pageB, 'DEV-B-LOT-1', 'DEV-B-TRUCK');

      // Reconnect both devices and synchronize drafts.
      await Promise.all([contextA.setOffline(false), contextB.setOffline(false)]);
      await expect(pageA.getByText('Online · 1 pending', { exact: true })).toBeVisible();
      await expect(pageB.getByText('Online · 1 pending', { exact: true })).toBeVisible();

      pageA.once('dialog', (dialog) => dialog.accept());
      await pageA.getByRole('button', { name: 'Sync drafts (1)' }).click();
      await expect.poll(() => sharedDrafts.length).toBe(1);

      pageB.once('dialog', (dialog) => dialog.accept());
      await pageB.getByRole('button', { name: 'Sync drafts (1)' }).click();
      await expect.poll(() => sharedDrafts.length).toBe(2);
    } finally {
      await Promise.all([contextA.close(), contextB.close()]);
    }
  });

  test('keeps offline initialization diagnostics out of the workspace UI', async ({ page }) => {
    await openOfflineWorkspace(page);
    await expect(page.getByText(/Offline diagnostics/)).toHaveCount(0);
    await expect.poll(async () => page.evaluate(() =>
      localStorage.getItem('bharatgodam-offline-workspace-diagnostics') || '',
    )).toContain('initialization-start');
    await expect.poll(async () => page.evaluate(() =>
      localStorage.getItem('bharatgodam-offline-workspace-diagnostics') || '',
    )).toContain('initialization-finished');
  });

  test('lets a new device retry its offline data download after a bootstrap failure', async ({ page }) => {
    const bootstrapFailures = { remaining: 100 };
    await mockSharedDraftApi(page, [], [], [], [], undefined, new Set(), bootstrapFailures);
    await page.goto('/offline', { waitUntil: 'domcontentloaded' });

    await expect(page.getByText(/does not have the reference data needed/)).toBeVisible();
    bootstrapFailures.remaining = 0;
    await page.getByRole('button', { name: 'Download offline data now' }).click();

    await expect(page.getByText('New inward (saved locally)')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Outward', exact: true })).toBeVisible();
  });

  test('keeps a bootstrap network interruption out of the console error log', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    await mockSharedDraftApi(page, []);
    await page.route('**/api/offline/bootstrap', (route) => route.abort());
    await page.goto('/offline', { waitUntil: 'domcontentloaded' });

    await expect(page.getByText(/This device does not have the reference data needed/)).toBeVisible();
    await page.waitForTimeout(1_200);
    expect(consoleErrors.some((message) =>
      message.includes('Unable to download authorized offline data'),
    )).toBe(false);
  });

  test('selects the only cached warehouse by default in Offline Inward and Outward', async ({ page }) => {
    await openOfflineWorkspace(page);
    const inwardForm = page.locator('form').first();
    await expect(inwardForm.locator('select').nth(0)).toHaveValue('warehouse-1');

    await page.getByRole('button', { name: 'Outward', exact: true }).click();
    await expect(page.getByText('Test Warehouse (Warehouse)', { exact: true })).toBeVisible();
  });

  test('shares an offline draft after reconnect and lets another device resume and delete it', async ({ page, browser }) => {
    const sharedDrafts: MockSharedDraft[] = [];
    const pendingStates: Array<{
      transactionId: string;
      type: MockSharedDraft['type'];
      status: 'PENDING' | 'SYNCING' | 'FAILED';
      deviceId: string;
      warehouseId?: string;
      createdAt: string;
      updatedAt: string;
    }> = [];
    const deletedTransactionIds: string[] = [];
    const metadataFailures = { remaining: 1, attempts: 0 };
    let finalSubmissionCount = 0;
    await page.route('**/api/offline/sync', async (route) => {
      finalSubmissionCount += 1;
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Automatic final submission is not allowed.' }),
      });
    });
    await mockSharedDraftApi(
      page,
      sharedDrafts,
      [],
      pendingStates,
      deletedTransactionIds,
      metadataFailures,
    );
    await prepareAuthenticatedOfflinePage(page);
    await expect(page.getByText(/Offline Test User|offline@example\.test/)).toBeVisible();
    await page.waitForTimeout(300);

    await page.context().setOffline(true);
    const form = page.locator('form').first();
    await form.locator('select').nth(0).selectOption('warehouse-1');
    await form.locator('select').nth(1).selectOption('client-1');
    await form.locator('select').nth(2).selectOption('commodity-1');
    await form.getByPlaceholder('Lot number').fill('CROSS-DEVICE-LOT');
    await form.getByPlaceholder('Truck number').fill('CROSS-DEVICE-TRUCK');
    await form.getByPlaceholder('Net weight (kg)').fill('100');
    await form.getByPlaceholder('Bags').fill('10');
    await form.locator('select').nth(3).selectOption('1');
    await form.locator('select').nth(4).selectOption('1');
    await form.locator('select').nth(5).selectOption('1');
    await form.getByRole('button', { name: 'Save inward offline' }).click();
    const [localDraft] = await readOfflineTransactions(page);
    expect(sharedDrafts).toHaveLength(0);

    await page.context().setOffline(false);
    await expect.poll(() => metadataFailures.attempts).toBeGreaterThan(0);
    await expect.poll(() => metadataFailures.attempts).toBeGreaterThan(1);
    await expect.poll(() => pendingStates.length).toBe(1);
    expect(metadataFailures.remaining).toBe(0);
    expect(sharedDrafts).toHaveLength(0);
    expect(finalSubmissionCount).toBe(0);
    expect(pendingStates[0].transactionId).toBe(localDraft.transactionId);

    const pendingContext = await browser.newContext({ baseURL: 'http://localhost:3100' });
    const pendingPage = await pendingContext.newPage();
    await mockSharedDraftApi(
      pendingPage,
      sharedDrafts,
      [],
      pendingStates,
      deletedTransactionIds,
    );
    await prepareAuthenticatedOfflinePage(pendingPage);
    await expect(pendingPage.getByText('Saved transactions: 1 · 1 pending sync')).toBeVisible();
    await expect(pendingPage.getByText(/payload is still on/)).toBeVisible();

    await setOfflineDraftRetryAt(
      page,
      localDraft.transactionId,
      new Date(Date.now() + 60_000).toISOString(),
    );
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Sync drafts (1)' }).click();
    await expect.poll(() => sharedDrafts.length).toBe(1);
    expect(sharedDrafts[0].status).toBe('DRAFT');
    expect(sharedDrafts[0].payload).toMatchObject({ common: { truckNo: 'CROSS-DEVICE-TRUCK' } });
    await expect(page.getByText('Saved transactions: 1 · 0 pending sync')).toBeVisible();

    const secondContext = await browser.newContext({ baseURL: 'http://localhost:3100' });
    try {
      const secondPage = await secondContext.newPage();
      await secondPage.route('**/api/offline/sync', async (route) => {
        finalSubmissionCount += 1;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Automatic final submission is not allowed.' }),
        });
      });
      await mockSharedDraftApi(secondPage, sharedDrafts, [], pendingStates, deletedTransactionIds);
      await prepareAuthenticatedOfflinePage(secondPage);
      await expect(secondPage.getByText('Saved transactions: 1')).toBeVisible();
      await expect(secondPage.getByRole('link', { name: 'Review drafts' })).toBeVisible();
      const savedRevision = sharedDrafts[0].revision;
      const duplicateSync = await secondPage.evaluate(async (draft) => {
        const response = await fetch('/api/offline/drafts', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            transactionId: draft.transactionId,
            type: draft.type,
            payload: draft.payload,
            expectedRevision: 1,
          }),
        });
        return { status: response.status, body: await response.json() };
      }, sharedDrafts[0]);
      expect(duplicateSync.status).toBe(200);
      expect(sharedDrafts).toHaveLength(1);
      expect(sharedDrafts[0].revision).toBe(savedRevision);
      await secondPage.getByText('View Transaction').click();
      await expect(secondPage.getByText('CROSS-DEVICE-LOT').first()).toBeVisible();
      await expect(secondPage.getByText(localDraft.transactionId)).toHaveCount(0);
      await secondPage.getByRole('button', { name: 'Resume Transaction' }).click();
      await expect(secondPage.getByPlaceholder('Truck number')).toHaveValue('CROSS-DEVICE-TRUCK');
      await secondPage.getByPlaceholder('Truck number').fill('CROSS-DEVICE-TRUCK-UPDATED');
      await secondPage.getByRole('button', { name: 'Save Draft Changes' }).click();
      await expect.poll(() => pendingStates.length).toBe(1);
      expect(sharedDrafts[0].payload).toMatchObject({
        common: { truckNo: 'CROSS-DEVICE-TRUCK' },
      });

      await pendingPage.reload({ waitUntil: 'networkidle' });
      await expect(pendingPage.getByText('Saved transactions: 1 · 1 pending sync')).toBeVisible();
      await expect(pendingPage.getByText(/payload is still on/)).toBeVisible();
      await expect(pendingPage.getByRole('button', { name: 'Resume Transaction' })).toBeDisabled();

      secondPage.once('dialog', (dialog) => dialog.accept());
      await secondPage.getByRole('button', { name: 'Sync drafts (1)' }).click();
      await expect.poll(() => sharedDrafts[0].revision).toBeGreaterThan(1);
      expect(sharedDrafts[0].payload).toMatchObject({
        common: { truckNo: 'CROSS-DEVICE-TRUCK-UPDATED' },
      });
      expect(finalSubmissionCount).toBe(0);

      secondPage.once('dialog', (dialog) => dialog.accept());
      await secondPage.getByRole('button', { name: 'Delete Draft' }).click();
      await expect(secondPage.getByText('No saved transactions are available.')).toBeVisible();
      expect(sharedDrafts).toHaveLength(0);
    } finally {
      await secondContext.close();
      await pendingContext.close();
    }
  });

  test('retains local edits and prevents resubmission when another device submits the draft', async ({ page }) => {
    const transactionId = '8a90fb2d-cd63-4d74-8a22-f9f5f0cf504e';
    const payload = {
      common: { truckNo: 'LOCAL-EDIT-TRUCK' },
      clients: [{ lotNo: 'LOCAL-EDIT-LOT' }],
    };
    let submitRequests = 0;
    await page.route('**/api/offline/sync', async (route) => {
      submitRequests += 1;
      await route.fulfill({ status: 500, body: 'Unexpected final submission' });
    });
    await mockSharedDraftApi(page, [], [transactionId]);
    await page.goto('/offline', { waitUntil: 'networkidle' });
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await seedOfflineDatabase(page);
    await page.evaluate(async (entry) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('bharatgodam-offline', 4);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('transactions', 'readwrite');
        transaction.objectStore('transactions').put(entry);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
    }, {
      transactionId,
      userId,
      type: 'COLD_INWARD',
      payload,
      status: 'DRAFT',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      attempts: 1,
      nextAttemptAt: new Date(Date.now() + 60_000).toISOString(),
      draftSyncState: 'FAILED',
      draftSyncError: 'A prior edit is awaiting review.',
      serverRevision: 1,
    });
    await page.reload({ waitUntil: 'networkidle' });

    await expect(page.getByText('Submitted on another device', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submitted elsewhere' })).toBeDisabled();
    expect(await readOfflineTransactions(page)).toMatchObject([{
      transactionId,
      status: 'DRAFT',
      serverSubmitted: true,
      payload,
    }]);
    expect(submitRequests).toBe(0);
  });

  test('queues inward data in IndexedDB and keeps it after an offline reload', async ({ page }) => {
    await openOfflineWorkspace(page);

    const form = page.locator('form').first();
    for (let index = 1; index <= 5; index += 1) {
      await form.locator('select').nth(0).selectOption('warehouse-1');
      await form.locator('select').nth(1).selectOption('client-1');
      await form.locator('select').nth(2).selectOption('commodity-1');
      await form.getByPlaceholder('Lot number').fill(`OFFLINE-LOT-${index}`);
      await form.getByPlaceholder('Truck number').fill(`TRUCK-${index}`);
      await form.getByPlaceholder('Net weight (kg)').fill('100');
      await form.getByPlaceholder('Bags').fill('10');
      await form.locator('select').nth(3).selectOption('1');
      await form.locator('select').nth(4).selectOption('1');
      await form.locator('select').nth(5).selectOption('1');
      await form.getByRole('button', { name: 'Save inward offline' }).click();
      await expect(page.getByText(`Saved transactions: ${index}`)).toBeVisible();
      await expect(form.locator('select').nth(0)).toHaveValue('');
      await expect(form.locator('select').nth(1)).toHaveValue('');
      await expect(form.locator('select').nth(2)).toHaveValue('');
      await expect(form.locator('select').nth(3)).toHaveValue('');
      await expect(form.locator('select').nth(4)).toHaveValue('');
      await expect(form.locator('select').nth(5)).toHaveValue('');
      await expect(form.getByPlaceholder('Lot number')).toHaveValue('');
      await expect(form.getByPlaceholder('Truck number')).toHaveValue('');
      await expect(form.getByPlaceholder('Net weight (kg)')).toHaveValue('');
      await expect(form.getByPlaceholder('Bags')).toHaveValue('');
      await expect(form.getByRole('button', { name: 'Manual Entry' })).toHaveAttribute('aria-pressed', 'true');
      await expect(form.locator('fieldset')).toHaveCount(1);
    }

    await expect(page.getByText(/Saved as a draft/i)).toBeVisible();
    await page.reload();
    await expect(page.getByText(/Offline Test User|offline@example\.test/)).toBeVisible();
    await expect(page.getByText('Saved transactions: 5')).toBeVisible();

    const saved = await readOfflineTransactions(page);
    expect(saved).toHaveLength(5);
    expect(new Set(saved.map((transaction) => transaction.transactionId)).size).toBe(5);
    for (const transaction of saved) {
      expect(transaction).toMatchObject({
        userId,
        type: 'COLD_INWARD',
        status: 'DRAFT',
      });
    }
  });

  test('preserves offline form data when IndexedDB draft writes fail', async ({ page }) => {
    await openOfflineWorkspace(page);
    await failOfflineTransactionWrites(page);

    const inwardForm = page.locator('form').first();
    await inwardForm.locator('select').nth(0).selectOption('warehouse-1');
    await inwardForm.locator('select').nth(1).selectOption('client-1');
    await inwardForm.locator('select').nth(2).selectOption('commodity-1');
    await inwardForm.getByPlaceholder('Lot number').fill('PRESERVE-INWARD');
    await inwardForm.getByPlaceholder('Truck number').fill('TRUCK-PRESERVE');
    await inwardForm.getByPlaceholder('Net weight (kg)').fill('100');
    await inwardForm.getByPlaceholder('Bags').fill('10');
    await inwardForm.locator('select').nth(3).selectOption('1');
    await inwardForm.locator('select').nth(4).selectOption('1');
    await inwardForm.locator('select').nth(5).selectOption('1');
    await inwardForm.getByRole('button', { name: 'Save inward offline' }).click();
    await expect(page.getByText('The transaction was not saved. Check device storage and try again.')).toBeVisible();
    await expect(inwardForm.getByPlaceholder('Lot number')).toHaveValue('PRESERVE-INWARD');
    await expect(inwardForm.getByPlaceholder('Truck number')).toHaveValue('TRUCK-PRESERVE');
    await expect(inwardForm.getByPlaceholder('Net weight (kg)')).toHaveValue('100');
    await expect(inwardForm.getByPlaceholder('Bags')).toHaveValue('10');
    await expect(inwardForm.locator('select').nth(0)).toHaveValue('warehouse-1');
    await expect(inwardForm.locator('select').nth(1)).toHaveValue('client-1');
    await expect(inwardForm.locator('select').nth(2)).toHaveValue('commodity-1');
    await expect(inwardForm.getByLabel('Chamber for stack 1')).toHaveValue('1');
    await expect(inwardForm.getByLabel('Floor for stack 1')).toHaveValue('1');
    await expect(inwardForm.getByLabel('Rack / stack 1')).toHaveValue('1');

    await page.getByRole('button', { name: 'Outward', exact: true }).click();
    await saveOfflineOutwardDraft(page, 'TRUCK-OUTWARD-PRESERVE', '15', '2');
    await expect(page.getByText('The outward draft was not saved. Check device storage and try again.')).toBeVisible();
    const outwardForm = page.locator('form').first();
    await expect(outwardForm.getByPlaceholder('Enter Truck Number')).toHaveValue('TRUCK-OUTWARD-PRESERVE');
    await expect(outwardForm.getByLabel('Outward weight for stack 1')).toHaveValue('15');
    await expect(outwardForm.getByLabel('Large bags for stack 1')).toHaveValue('2');
    await expect(outwardForm.getByRole('button', { name: 'Scan Receipt QR' })).toBeVisible();
    expect(await readOfflineTransactions(page)).toHaveLength(0);
  });

  test('saves offline inward Stack QR mode and scanned details in the draft payload', async ({ page }) => {
    await openOfflineWorkspace(page);

    const form = page.locator('form').first();
    await form.locator('select').nth(0).selectOption('warehouse-1');
    await form.locator('select').nth(1).selectOption('client-1');
    await form.locator('select').nth(2).selectOption('commodity-1');
    await form.getByPlaceholder('Lot number').fill('OFFLINE-QR-LOT');
    await form.getByPlaceholder('Truck number').fill('TRUCK-QR');
    await form.getByPlaceholder('Net weight (kg)').fill('100');
    await form.getByPlaceholder('Bags').fill('10');
    await form.getByRole('button', { name: 'Scan Stack QR' }).click();
    await form.getByRole('button', { name: 'Scan QR', exact: true }).click();

    const qrText = 'Chamber:C1 | Floor:Floor 1 | Stack:1';
    const scanner = page.getByRole('dialog');
    await scanner.getByPlaceholder('Scan or paste QR code text...').fill(qrText);
    await scanner.getByRole('button', { name: 'Submit', exact: true }).click();

    await expect(form.getByText('Chamber: C1')).toBeVisible();
    await form.getByRole('button', { name: 'Save inward offline' }).click();
    await expect(page.getByText(/Saved as a draft/i)).toBeVisible();

    const [saved] = await readOfflineTransactions(page);
    expect(saved.payload.stackEntryMode).toBe('SCAN_QR');
    expect(saved.payload.clients?.[0]?.stacks?.[0]).toMatchObject({
      chamberNo: 1,
      floorNo: 1,
      stackNo: 1,
      stackQrText: qrText,
    });
  });

  test('keeps inward Drafts local on reconnect and submits only after an explicit retryable action', async ({ page }) => {
    let syncAttempts = 0;
    const submittedIds: string[] = [];
    const sharedDrafts: MockSharedDraft[] = [];
    await page.route('**/api/offline/sync', async (route) => {
      syncAttempts += 1;
      const requestBody = route.request().postDataJSON() as { transactionId: string };
      submittedIds.push(requestBody.transactionId);
      if (syncAttempts === 1) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Temporarily unavailable' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { receiptNumber: 'COLD-RECEIPT-1' } }),
      });
    });
    await mockSharedDraftApi(page, sharedDrafts);

    await openOfflineWorkspace(page);
    const form = page.locator('form').first();
    await form.locator('select').nth(0).selectOption('warehouse-1');
    await form.locator('select').nth(1).selectOption('client-1');
    await form.locator('select').nth(2).selectOption('commodity-1');
    await form.getByPlaceholder('Lot number').fill('EXPLICIT-SUBMIT-LOT');
    await form.getByPlaceholder('Truck number').fill('TRUCK-SUBMIT');
    await form.getByPlaceholder('Net weight (kg)').fill('100');
    await form.getByPlaceholder('Bags').fill('10');
    await form.locator('select').nth(3).selectOption('1');
    await form.locator('select').nth(4).selectOption('1');
    await form.locator('select').nth(5).selectOption('1');
    await form.getByRole('button', { name: 'Save inward offline' }).click();
    await expect(page.getByText('Saved transactions: 1')).toBeVisible();

    await page.context().setOffline(false);
    await page.waitForTimeout(500);
    expect(syncAttempts).toBe(0);
    expect(await readOfflineTransactions(page)).toMatchObject([
      { type: 'COLD_INWARD', status: 'DRAFT' },
    ]);

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Submit Transaction' }).click();
    await expect(page.getByRole('status').filter({
      hasText: 'Temporarily unavailable',
    })).toBeVisible();
    expect(await readOfflineTransactions(page)).toMatchObject([
      { type: 'COLD_INWARD', status: 'DRAFT', lastError: 'Temporarily unavailable' },
    ]);

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Submit Transaction' }).click();
    await expect.poll(async () => (await readOfflineTransactions(page))[0]?.status)
      .toBe('SYNCED');
    expect(syncAttempts).toBe(2);
    expect(submittedIds).toHaveLength(2);
    expect(submittedIds[0]).toBe(submittedIds[1]);
    expect(sharedDrafts).toHaveLength(1);
    expect(await readOfflineTransactions(page)).toMatchObject([
      { type: 'COLD_INWARD', status: 'SYNCED' },
    ]);
  });

  test('marks an inward Draft as conflicted when sync finds a duplicate Lot No.', async ({ page }) => {
    const sharedDrafts: MockSharedDraft[] = [];
    const conflictOnUpload = new Set<string>();
    let finalSubmissionCount = 0;
    const uploadedTransactionIds: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/api/offline/drafts') && request.method() === 'PUT') {
        const body = request.postDataJSON() as { transactionId: string };
        uploadedTransactionIds.push(body.transactionId);
      }
    });
    await page.route('**/api/offline/sync', async (route) => {
      finalSubmissionCount += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true }),
      });
    });
    await mockSharedDraftApi(page, sharedDrafts, [], [], [], undefined, conflictOnUpload);
    await openOfflineWorkspace(page);

    const form = page.locator('form').first();
    await form.locator('select').nth(0).selectOption('warehouse-1');
    await form.locator('select').nth(1).selectOption('client-1');
    await form.locator('select').nth(2).selectOption('commodity-1');
    await form.getByPlaceholder('Lot number').fill('DUPLICATE-LOT-248');
    await form.getByPlaceholder('Truck number').fill('DUPLICATE-TRUCK');
    await form.getByPlaceholder('Net weight (kg)').fill('100');
    await form.getByPlaceholder('Bags').fill('10');
    await form.locator('select').nth(3).selectOption('1');
    await form.locator('select').nth(4).selectOption('1');
    await form.locator('select').nth(5).selectOption('1');
    await form.getByRole('button', { name: 'Save inward offline' }).click();

    const [localDraft] = await readOfflineTransactions(page);
    const now = new Date().toISOString();
    sharedDrafts.push({
      transactionId: '44aa6827-24f3-4cbb-8e74-88a35c54d313',
      type: 'COLD_INWARD',
      payload: localDraft.payload,
      status: 'DRAFT',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    });
    conflictOnUpload.add(localDraft.transactionId);

    await page.context().setOffline(false);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Sync drafts (1)' }).click();

    await expect.poll(() => uploadedTransactionIds).toContain(localDraft.transactionId);
    await expect.poll(async () => (await readOfflineTransactions(page))
      .find((draft) => draft.transactionId === localDraft.transactionId)?.serverStatus)
      .toBe('CONFLICT');
    expect(finalSubmissionCount).toBe(0);
    expect(sharedDrafts.every((draft) => draft.status === 'CONFLICT')).toBe(true);
    expect(await readOfflineTransactions(page)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        transactionId: localDraft.transactionId,
        status: 'DRAFT',
        serverStatus: 'CONFLICT',
      }),
    ]));
  });

  test('splits inward across multiple stacks and rejects mismatched allocation totals', async ({ page }) => {
    await openOfflineWorkspace(page);

    const form = page.locator('form').first();
    await form.locator('select').nth(0).selectOption('warehouse-1');
    await form.locator('select').nth(1).selectOption('client-1');
    await form.locator('select').nth(2).selectOption('commodity-1');
    await form.getByPlaceholder('Lot number').fill('MULTI-STACK-LOT');
    await form.getByPlaceholder('Truck number').fill('TRUCK-MULTI');
    await form.getByPlaceholder('Net weight (kg)').fill('100');
    await form.getByPlaceholder('Bags').fill('10');
    await form.getByLabel('Chamber for stack 1').selectOption('1');
    await form.getByLabel('Floor for stack 1').selectOption('1');
    await form.getByLabel('Rack / stack 1').selectOption('1');
    await form.getByRole('button', { name: 'Add another stack' }).click();
    await form.getByLabel('Chamber for stack 2').selectOption('1');
    await form.getByLabel('Floor for stack 2').selectOption('1');
    await form.getByLabel('Rack / stack 2').selectOption('2');
    await form.getByLabel('Allocated weight for stack 1').fill('40');
    await form.getByLabel('Allocated bags for stack 1').fill('4');
    await form.getByLabel('Allocated weight for stack 2').fill('50');
    await form.getByLabel('Allocated bags for stack 2').fill('5');
    await form.getByRole('button', { name: 'Save inward offline' }).click();
    await expect(page.getByRole('status').filter({
      hasText: 'Stack allocations must add up to the total inward weight and bags.',
    })).toBeVisible();
    expect(await readOfflineTransactions(page)).toHaveLength(0);

    await form.getByLabel('Allocated weight for stack 2').fill('60');
    await form.getByLabel('Allocated bags for stack 2').fill('6');
    await form.getByRole('button', { name: 'Save inward offline' }).click();
    await expect(page.getByText('Saved transactions: 1')).toBeVisible();
    await expect(form.locator('fieldset')).toHaveCount(1);
    await expect(form.getByLabel('Chamber for stack 1')).toHaveValue('');

    const [saved] = await readOfflineTransactions(page);
    expect(saved.payload.clients?.[0].stacks).toEqual([
      {
        chamberName: 'C1',
        chamberNo: 1,
        floorNo: 1,
        stackNo: 1,
        allocatedWeight: 40,
        allocatedBags: 4,
      },
      {
        chamberName: 'C1',
        chamberNo: 1,
        floorNo: 1,
        stackNo: 2,
        allocatedWeight: 60,
        allocatedBags: 6,
      },
    ]);
  });

  test('calculates offline inward stack weights and bags from totals and each other', async ({ page }) => {
    await openOfflineWorkspace(page);

    const form = page.locator('form').first();
    await form.locator('select').nth(0).selectOption('warehouse-1');
    await form.locator('select').nth(1).selectOption('client-1');
    await form.locator('select').nth(2).selectOption('commodity-1');
    await form.getByPlaceholder('Lot number').fill('AUTO-CALC-LOT');
    await form.getByPlaceholder('Truck number').fill('AUTO-CALC-TRUCK');
    await form.getByPlaceholder('Net weight (kg)').fill('100');
    await form.getByPlaceholder('Bags').fill('10');
    await expect(form.getByText('Average weight per bag: 10 kg')).toBeVisible();
    await form.getByLabel('Chamber for stack 1').selectOption('1');
    await form.getByLabel('Floor for stack 1').selectOption('1');
    await form.getByLabel('Rack / stack 1').selectOption('1');
    await form.getByRole('button', { name: 'Add another stack' }).click();
    await form.getByLabel('Chamber for stack 2').selectOption('1');
    await form.getByLabel('Floor for stack 2').selectOption('1');
    await form.getByLabel('Rack / stack 2').selectOption('2');

    await form.getByLabel('Allocated weight for stack 1').fill('30');
    await expect(form.getByLabel('Allocated bags for stack 1')).toHaveValue('3');
    await form.getByLabel('Allocated bags for stack 1').fill('4');
    await expect(form.getByLabel('Allocated weight for stack 1')).toHaveValue('40');

    await form.getByPlaceholder('Net weight (kg)').fill('120');
    await expect(form.getByLabel('Allocated weight for stack 1')).toHaveValue('48');
    await form.getByLabel('Allocated bags for stack 2').fill('6');
    await expect(form.getByLabel('Allocated weight for stack 2')).toHaveValue('72');
    await form.getByRole('spinbutton', { name: 'Bags', exact: true }).fill('20');
    await expect(form.getByLabel('Allocated weight for stack 1')).toHaveValue('24');
    await expect(form.getByLabel('Allocated weight for stack 2')).toHaveValue('36');
    await form.getByPlaceholder('Net weight (kg)').fill('100');
    await expect(form.getByLabel('Allocated weight for stack 1')).toHaveValue('20');
    await expect(form.getByLabel('Allocated weight for stack 2')).toHaveValue('30');

    await form.getByLabel('Allocated bags for stack 1').fill('8');
    await form.getByLabel('Allocated bags for stack 2').fill('12');
    await expect(form.getByLabel('Allocated weight for stack 1')).toHaveValue('40');
    await expect(form.getByLabel('Allocated weight for stack 2')).toHaveValue('60');
    await form.getByRole('button', { name: 'Save inward offline' }).click();
    await expect(page.getByText('Saved transactions: 1')).toBeVisible();

    const [saved] = await readOfflineTransactions(page);
    expect(saved.payload.clients?.[0].stacks).toEqual([
      expect.objectContaining({ stackNo: 1, allocatedWeight: 40, allocatedBags: 8 }),
      expect.objectContaining({ stackNo: 2, allocatedWeight: 60, allocatedBags: 12 }),
    ]);
  });

  test('rejects fractional and over-total offline inward stack allocations', async ({ page }) => {
    await openOfflineWorkspace(page);

    const form = page.locator('form').first();
    await form.locator('select').nth(0).selectOption('warehouse-1');
    await form.locator('select').nth(1).selectOption('client-1');
    await form.locator('select').nth(2).selectOption('commodity-1');
    await form.getByPlaceholder('Lot number').fill('INVALID-AUTO-CALC-LOT');
    await form.getByPlaceholder('Truck number').fill('INVALID-AUTO-CALC-TRUCK');
    await form.getByPlaceholder('Net weight (kg)').fill('100');
    await form.getByPlaceholder('Bags').fill('10');
    await form.getByLabel('Chamber for stack 1').selectOption('1');
    await form.getByLabel('Floor for stack 1').selectOption('1');
    await form.getByLabel('Rack / stack 1').selectOption('1');
    await form.getByRole('button', { name: 'Add another stack' }).click();
    await form.getByLabel('Chamber for stack 2').selectOption('1');
    await form.getByLabel('Floor for stack 2').selectOption('1');
    await form.getByLabel('Rack / stack 2').selectOption('2');

    await form.getByLabel('Allocated weight for stack 1').fill('25');
    await expect(form.getByLabel('Allocated bags for stack 1')).toHaveValue('2.5');
    await expect(form.getByRole('alert')).toContainText('fractional bag count');
    await form.getByLabel('Allocated bags for stack 1').fill('3.5');
    await expect(form.getByRole('alert')).toContainText('fractional bag count');
    await expect(form.getByLabel('Allocated weight for stack 1')).toHaveValue('');

    await form.getByLabel('Allocated bags for stack 1').fill('11');
    await expect(form.getByLabel('Allocated weight for stack 1')).toHaveValue('110');
    await expect(form.getByRole('alert')).toContainText('cannot exceed');
    expect(await readOfflineTransactions(page)).toHaveLength(0);

    await form.getByLabel('Allocated bags for stack 1').fill('5');
    await form.getByLabel('Allocated bags for stack 2').fill('5');
    await expect(form.getByRole('alert')).toHaveCount(0);
    await form.getByRole('button', { name: 'Save inward offline' }).click();
    await expect(page.getByText('Saved transactions: 1')).toBeVisible();
    const [saved] = await readOfflineTransactions(page);
    expect(saved.payload.clients?.[0].stacks).toEqual([
      expect.objectContaining({ stackNo: 1, allocatedWeight: 50, allocatedBags: 5 }),
      expect.objectContaining({ stackNo: 2, allocatedWeight: 50, allocatedBags: 5 }),
    ]);
  });

  test('resumes and edits an inward Draft without changing its transaction ID', async ({ page }) => {
    let submittedId = '';
    const sharedDrafts: MockSharedDraft[] = [];
    await page.route('**/api/offline/sync', async (route) => {
      submittedId = (route.request().postDataJSON() as { transactionId: string }).transactionId;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { receiptNumber: 'INWARD-RESUME-1' } }),
      });
    });
    await mockSharedDraftApi(page, sharedDrafts);

    await openOfflineWorkspace(page);
    const form = page.locator('form').first();
    await form.locator('select').nth(0).selectOption('warehouse-1');
    await form.locator('select').nth(1).selectOption('client-1');
    await form.locator('select').nth(2).selectOption('commodity-1');
    await form.getByPlaceholder('Lot number').fill('RESUME-INWARD-LOT');
    await form.getByPlaceholder('Truck number').fill('TRUCK-BEFORE');
    await form.getByPlaceholder('Net weight (kg)').fill('100');
    await form.getByPlaceholder('Bags').fill('10');
    await form.locator('select').nth(3).selectOption('1');
    await form.locator('select').nth(4).selectOption('1');
    await form.locator('select').nth(5).selectOption('1');
    await form.getByRole('button', { name: 'Save inward offline' }).click();
    const [beforeEdit] = await readOfflineTransactions(page);

    await page.getByRole('button', { name: 'Resume Transaction' }).click();
    await expect(page.getByRole('heading', { name: 'Resume inward draft' })).toBeVisible();
    await page.getByPlaceholder('Truck number').fill('TRUCK-AFTER');
    await page.getByRole('button', { name: 'Save Draft Changes' }).click();

    let [afterEdit] = await readOfflineTransactions(page);
    expect(afterEdit.transactionId).toBe(beforeEdit.transactionId);
    expect(afterEdit.status).toBe('DRAFT');
    expect(afterEdit.payload.common?.truckNo).toBe('TRUCK-AFTER');

    await page.reload();
    await expect(page.getByText('Saved transactions: 1')).toBeVisible();
    await page.getByRole('button', { name: 'Resume Transaction' }).click();
    await expect(page.getByPlaceholder('Truck number')).toHaveValue('TRUCK-AFTER');
    await page.getByRole('button', { name: 'Save Draft Changes' }).click();
    await page.context().setOffline(false);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Submit Transaction' }).click();
    await expect.poll(async () => (await readOfflineTransactions(page))[0]?.status)
      .toBe('SYNCED');
    [afterEdit] = await readOfflineTransactions(page);
    expect(afterEdit.transactionId).toBe(beforeEdit.transactionId);
    expect(submittedId).toBe(beforeEdit.transactionId);
    expect(sharedDrafts).toHaveLength(1);
  });

  test('resolves receipt QR locally and queues full-featured outward drafts', async ({ page }) => {
    await openOfflineWorkspace(page);
    await page.getByRole('button', { name: 'Outward', exact: true }).click();
    await scanCachedOutwardReceipt(page, 'unknown-rack');
    await expect(page.getByText(/No matching inward or ownership-transfer stock/)).toBeVisible();

    for (let index = 1; index <= 5; index += 1) {
      await saveOfflineOutwardDraft(page, `TRUCK-${index}`, '25', '2');
      await expect(page.getByText(`Saved transactions: ${index}`)).toBeVisible();
      const form = page.locator('form').first();
      await expect(form.getByPlaceholder('Enter Truck Number')).toHaveValue('');
      await expect(form.getByText('Select Lot Numbers...', { exact: true })).toBeVisible();
      await expect(form.getByRole('button', { name: 'Save Outward Draft' })).toBeDisabled();
    }

    await expect(page.getByText(/Outward saved as a draft/i)).toBeVisible();
    await expect(page.getByText(/OUTWARD ·/)).toHaveCount(5);
    await page.getByText('View Transaction').first().click();
    await expect(page.getByText(/TRUCK-[1-5]/).first()).toBeVisible();
    const saved = await readOfflineTransactions(page);
    expect(saved).toHaveLength(5);
    for (const transaction of saved) {
      await expect(page.getByText(transaction.transactionId)).toHaveCount(0);
    }
    expect(new Set(saved.map((transaction) => transaction.transactionId)).size).toBe(5);
    for (const transaction of saved) {
      expect(transaction).toMatchObject({
        userId,
        type: 'COLD_OUTWARD',
        status: 'DRAFT',
      });
    }
  });

  test('searches and selects outward lots from cached data without a server action', async ({ page }) => {
    let serverActionRequests = 0;
    await openOfflineWorkspace(page);
    page.on('request', (request) => {
      if (request.headers()['next-action']) serverActionRequests += 1;
    });
    await page.getByRole('button', { name: 'Outward', exact: true }).click();
    const form = page.locator('form').first();
    await form.getByText('Select Lot Numbers...', { exact: true }).click();
    await form.getByPlaceholder('Search by Lot No...').fill('LOT-1');
    await expect(form.getByText('LOT-1', { exact: true })).toBeVisible();
    await form.getByText('LOT-1', { exact: true }).click();
    await form.getByRole('button', { name: 'Add Selected' }).click();
    await expect(form.getByText('1 inward(s) selected')).toBeVisible();
    expect(serverActionRequests).toBe(0);
  });

  test('resumes a full outward draft and syncs only after explicit confirmation', async ({ page }) => {
    let submittedId = '';
    const submittedIds: string[] = [];
    let submittedPayload: Record<string, any> | undefined;
    await page.route('**/api/offline/sync', async (route) => {
      const requestBody = route.request().postDataJSON() as {
        transactionId: string;
        payload: Record<string, any>;
      };
      submittedId = requestBody.transactionId;
      submittedPayload = requestBody.payload;
      submittedIds.push(submittedId);
      if (submittedIds.length === 1) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Temporarily unavailable' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { receiptNumber: 'OUTWARD-RESUME-1' } }),
      });
    });

    const data = structuredClone(offlineData);
    const cachedInward = data.inwards[0];
    const availableAllocations = data.outwardStock[0].inwards[0].availableAllocations;
    await openOfflineWorkspace(page, {
      ...data,
      inwards: [{ ...cachedInward, availableAllocations }],
    });
    await page.getByRole('button', { name: 'Outward', exact: true }).click();
    await saveOfflineOutwardDraft(page, 'OUTWARD-BEFORE', '25', '2', undefined, true);
    const [beforeEdit] = await readOfflineTransactions(page);
    expect(beforeEdit.payload.items?.[0]).toMatchObject({
      verifyStockWithQr: true,
      verifiedStacks: { '1_1_1': true, '1_1_2': true },
    });

    await page.getByRole('button', { name: 'Resume Transaction' }).click();
    await expect(page.getByRole('heading', { name: 'Resume outward draft' })).toBeVisible();
    const form = page.locator('form').first();
    await expect(form.getByText('Verified ✓')).toHaveCount(2);
    await form.getByPlaceholder('Enter Truck Number').fill('OUTWARD-AFTER');
    await form.getByLabel('Outward weight for stack 1').fill('30');
    await page.getByRole('button', { name: 'Save Draft Changes' }).click();

    let [afterEdit] = await readOfflineTransactions(page);
    expect(afterEdit.transactionId).toBe(beforeEdit.transactionId);
    expect(afterEdit.status).toBe('DRAFT');
    expect(afterEdit.payload.truckNo).toBe('OUTWARD-AFTER');
    expect(afterEdit.payload.items?.[0]).toMatchObject({
      quantityKg: 30,
      bagsCount: 3,
      verifyStockWithQr: true,
      verifiedStacks: { '1_1_1': true, '1_1_2': true },
    });

    await page.context().setOffline(false);
    await page.waitForTimeout(500);
    expect(submittedIds).toHaveLength(0);

    page.once('dialog', (dialog) => dialog.dismiss());
    await page.getByRole('button', { name: 'Submit Transaction' }).click();
    await expect(page.getByText('Pending Sync', { exact: true })).toBeVisible();
    expect(submittedIds).toHaveLength(0);

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Submit Transaction' }).click();
    await expect(page.getByText('Sync Failed')).toBeVisible();
    [afterEdit] = await readOfflineTransactions(page);
    expect(afterEdit.transactionId).toBe(beforeEdit.transactionId);
    expect(afterEdit.payload).toEqual(expect.objectContaining({ truckNo: 'OUTWARD-AFTER' }));
    expect(afterEdit.lastError).toBe('Temporarily unavailable');

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Submit Transaction' }).click();
    await expect(page.getByText('Synced')).toBeVisible();
    [afterEdit] = await readOfflineTransactions(page);
    expect(afterEdit.transactionId).toBe(beforeEdit.transactionId);
    expect(submittedId).toBe(beforeEdit.transactionId);
    expect(submittedIds).toEqual([beforeEdit.transactionId, beforeEdit.transactionId]);
    expect(submittedPayload?.items?.[0]).toMatchObject({
      verifyStockWithQr: true,
      verifiedStacks: { '1_1_1': true, '1_1_2': true },
    });
  });

  test('resumes outward drafts saved with the cached stock unique key', async ({ page }) => {
    const data = structuredClone(offlineData);
    const uniqueKey = 'inward-1:client-1';
    data.outwardStock[0].inwards[0].uniqueKey = uniqueKey;

    await openOfflineWorkspace(page, data);
    await page.getByRole('button', { name: 'Outward', exact: true }).click();
    await saveOfflineOutwardDraft(page, 'UNIQUE-KEY-TRUCK', '25', '2');

    const [saved] = await readOfflineTransactions(page);
    await page.evaluate(async ({ transactionId, uniqueKey }) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('bharatgodam-offline', 4);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('transactions', 'readwrite');
        const store = transaction.objectStore('transactions');
        const request = store.get(transactionId);
        request.onsuccess = () => {
          const draft = request.result;
          if (!draft) {
            transaction.abort();
            reject(new Error('Outward draft was not found.'));
            return;
          }
          draft.payload.items[0].inwardId = uniqueKey;
          store.put(draft);
        };
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error || new Error('Outward draft update aborted.'));
      });
      database.close();
    }, { transactionId: saved.transactionId, uniqueKey });

    await page.getByRole('button', { name: 'Resume Transaction' }).click();
    await expect(page.getByRole('heading', { name: 'Resume outward draft' })).toBeVisible();
  });

  test('preserves verified outward stacks through editing, draft sync, and reopening', async ({ page, browser }) => {
    const sharedDrafts: MockSharedDraft[] = [];
    await mockSharedDraftApi(page, sharedDrafts);
    await openOfflineWorkspace(page);
    await page.getByRole('button', { name: 'Outward', exact: true }).click();
    await scanCachedOutwardReceipt(page);

    let form = page.locator('form').first();
    await expect(form.getByLabel('Verify Stock with QR')).toBeChecked();
    await verifyOutwardStack(page, 1);
    await verifyOutwardStack(page, 2);
    await expect(form.getByText('Verified ✓', { exact: true })).toHaveCount(2);
    await form.getByPlaceholder('Enter Truck Number').fill('VERIFIED-TRUCK');
    await form.getByLabel('Outward weight for stack 1').fill('25');
    await form.getByLabel('Large bags for stack 1').fill('2');
    await form.getByLabel('Outward weight for stack 2').fill('20');
    await form.getByLabel('Large bags for stack 2').fill('1');
    await form.getByRole('button', { name: 'Save Outward Draft' }).click();

    let [draft] = await readOfflineTransactions(page);
    expect(draft.payload.items).toHaveLength(2);
    for (const item of draft.payload.items || []) {
      expect(item).toMatchObject({
        verifyStockWithQr: true,
        verifiedStacks: { '1_1_1': true, '1_1_2': true },
      });
    }

    await page.getByRole('button', { name: 'Resume Transaction' }).click();
    form = page.locator('form').first();
    await expect(form.getByLabel('Verify Stock with QR')).toBeChecked();
    await expect(form.getByText('Verified ✓', { exact: true })).toHaveCount(2);
    await form.getByPlaceholder('Enter Truck Number').fill('VERIFIED-TRUCK-EDITED');
    await form.getByRole('button', { name: 'Save Draft Changes' }).click();

    [draft] = await readOfflineTransactions(page);
    expect(draft.payload.truckNo).toBe('VERIFIED-TRUCK-EDITED');
    expect(draft.payload.items?.[0]).toMatchObject({
      verifyStockWithQr: true,
      verifiedStacks: { '1_1_1': true, '1_1_2': true },
    });

    await page.context().setOffline(false);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Sync drafts (1)' }).click();
    await expect.poll(() => sharedDrafts.length).toBe(1);
    expect(sharedDrafts[0].payload.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        verifyStockWithQr: true,
        verifiedStacks: { '1_1_1': true, '1_1_2': true },
      }),
    ]));

    const secondContext = await browser.newContext({ baseURL: 'http://localhost:3100' });
    try {
      const secondPage = await secondContext.newPage();
      await mockSharedDraftApi(secondPage, sharedDrafts);
      await prepareAuthenticatedOfflinePage(secondPage);
      await expect(secondPage.getByText(/Saved transactions: 1/)).toBeVisible();
      await secondPage.getByRole('button', { name: 'Resume Transaction' }).click();
      const reopenedForm = secondPage.locator('form').first();
      await expect(reopenedForm.getByLabel('Verify Stock with QR')).toBeChecked();
      await expect(reopenedForm.getByText('Verified ✓', { exact: true })).toHaveCount(2);
    } finally {
      await secondContext.close();
    }
  });

  test('keeps individual unverified stacks unverified in an outward draft', async ({ page }) => {
    await openOfflineWorkspace(page);
    await page.getByRole('button', { name: 'Outward', exact: true }).click();
    await scanCachedOutwardReceipt(page);
    let form = page.locator('form').first();
    await verifyOutwardStack(page, 1);
    await form.getByLabel('Verify Stock with QR').uncheck();
    await form.getByPlaceholder('Enter Truck Number').fill('PARTIAL-VERIFICATION');
    await form.getByLabel('Outward weight for stack 1').fill('25');
    await form.getByLabel('Large bags for stack 1').fill('2');
    await form.getByLabel('Outward weight for stack 2').fill('20');
    await form.getByLabel('Large bags for stack 2').fill('1');
    await form.getByRole('button', { name: 'Save Outward Draft' }).click();

    const [draft] = await readOfflineTransactions(page);
    expect(draft.payload.items?.[0]).toMatchObject({
      verifyStockWithQr: false,
      verifiedStacks: { '1_1_1': true },
    });

    await page.getByRole('button', { name: 'Resume Transaction' }).click();
    form = page.locator('form').first();
    await expect(form.getByLabel('Verify Stock with QR')).not.toBeChecked();
    await form.getByLabel('Verify Stock with QR').check();
    await expect(form.getByText('Verification Pending (1/2 stacks verified)')).toBeVisible();
    await expect(form.getByText('Verified ✓', { exact: true })).toHaveCount(1);
    await expect(form.getByRole('button', { name: 'Scan Stack QR' })).toHaveCount(1);
  });

  test('supports multi-stack outward and deducts local drafts from available stock', async ({ page }) => {
    await openOfflineWorkspace(page);
    await page.getByRole('button', { name: 'Outward', exact: true }).click();
    await saveOfflineOutwardDraft(page, 'MULTI-STACK-TRUCK', '30', '3', '20');
    const [saved] = await readOfflineTransactions(page);
    expect(saved.payload.items).toHaveLength(2);
    expect(saved.payload.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ stackNo: 1, quantityKg: 30, bagsCount: 3 }),
      expect.objectContaining({ stackNo: 2, quantityKg: 10, bagsCount: 1 }),
    ]));

    await scanCachedOutwardReceipt(page);
    const form = page.locator('form').first();
    await form.getByLabel('Verify Stock with QR').uncheck();
    await form.getByLabel('Use stack 2').uncheck();
    await form.getByPlaceholder('Enter Truck Number').fill('OVER-STOCK-TRUCK');
    await form.getByLabel('Large bags for stack 1').fill('2');
    await form.getByLabel('Outward weight for stack 1').fill('271');
    await form.getByRole('button', { name: 'Save Outward Draft' }).click();
    await expect(page.getByText(/exceeds available quantity/)).toBeVisible();
    expect(await readOfflineTransactions(page)).toHaveLength(1);
  });

  test('displays resolved warehouse name on selected outward stock and resumed offline drafts', async ({ page }) => {
    const stringWarehouseData = {
      ...offlineData,
      outwardStock: [{
        ...offlineData.outwardStock[0],
        inwards: [{
          ...offlineData.outwardStock[0].inwards[0],
          warehouseId: 'warehouse-1' as unknown as { _id: string; name: string },
        }],
      }],
    };
    await openOfflineWorkspace(page, stringWarehouseData);
    await page.getByRole('button', { name: 'Outward', exact: true }).click();
    await scanCachedOutwardReceipt(page);

    let form = page.locator('form').first();
    await expect(form.getByText(/Test Warehouse · C1\/F1\/S1, C1\/F1\/S2/)).toBeVisible();
    await expect(form.getByText('Test Warehouse → C1 / Floor 1 / Stack 1')).toBeVisible();

    await form.getByLabel('Verify Stock with QR').uncheck();
    await form.getByLabel('Use stack 2').uncheck();
    await form.getByPlaceholder('Enter Truck Number').fill('WH-CHECK-TRUCK');
    await form.getByLabel('Outward weight for stack 1').fill('25');
    await form.getByLabel('Large bags for stack 1').fill('2');
    await form.getByRole('button', { name: 'Save Outward Draft' }).click();
    await expect(page.getByText('Saved transactions: 1')).toBeVisible();

    await page.getByRole('button', { name: 'Resume Transaction' }).click();
    form = page.locator('form').first();
    await expect(form.getByText(/Test Warehouse · C1\/F1\/S1, C1\/F1\/S2/)).toBeVisible();
    await expect(form.getByText('Test Warehouse → C1 / Floor 1 / Stack 1')).toBeVisible();
  });
});
