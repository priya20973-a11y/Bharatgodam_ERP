export type OfflineTransactionStatus =
  | 'DRAFT'
  | 'PENDING_SYNC'
  | 'SYNCING'
  | 'SYNCED'
  | 'FAILED';

export type OfflineDraftSyncState =
  | 'PENDING_SYNC'
  | 'SYNCING'
  | 'SYNCED'
  | 'FAILED'
  | 'DELETE_PENDING';

export interface OfflineAuthSnapshot {
  userId: string;
  email?: string | null;
  fullName?: string | null;
  role?: string | null;
  storagePlan?: string | null;
  isStaff?: boolean;
  permissions?: Record<string, Record<string, boolean>>;
  assignedWarehouseIds?: string[];
  wspPermissions?: Record<string, unknown>;
  expiresAt: string;
  updatedAt: string;
}

export interface OfflineTransaction {
  transactionId: string;
  userId: string;
  type: 'COLD_INWARD' | 'COLD_OUTWARD';
  payload: Record<string, unknown>;
  deviceId?: string;
  status: OfflineTransactionStatus;
  createdAt: string;
  updatedAt: string;
  attempts: number;
  nextAttemptAt: string;
  lastError?: string;
  submissionUncertain?: boolean;
  serverResult?: unknown;
  draftSyncState?: OfflineDraftSyncState;
  draftSyncError?: string;
  serverRevision?: number;
  serverStatus?: 'DRAFT' | 'CONFLICT';
  conflictGroupIds?: string[];
  lotEntries?: SharedOfflineDraft['lotEntries'];
  createdByDevice?: string;
  updatedByDevice?: string;
  isDeleted?: boolean;
  deleted?: boolean;
  serverSubmitted?: boolean;
  remotePendingOnly?: boolean;
  warehouseId?: string;
}

export interface SharedOfflinePendingState {
  transactionId: string;
  type: OfflineTransaction['type'];
  status: 'PENDING' | 'SYNCING' | 'FAILED';
  deviceId: string;
  warehouseId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OfflineDraftSyncCounts {
  all: number;
  drafts: number;
  pending: number;
  synced: number;
  conflicts: number;
}

export interface SharedOfflineDraft {
  transactionId: string;
  type: OfflineTransaction['type'];
  payload: Record<string, unknown>;
  status: 'DRAFT' | 'CONFLICT';
  revision: number;
  version?: number;
  createdAt: string;
  updatedAt: string;
  createdByDevice?: string;
  updatedByDevice?: string;
  lotEntries?: Array<{
    lineIndex: number;
    lotNo: string;
    lotNoKey: string;
    clientId: string;
    clientName: string;
    commodityId: string;
    commodity: string;
    variety: string;
    warehouseId: string;
    warehouse: string;
    seasonKey: string;
    conflictGroupId?: string;
  }>;
  conflictGroupIds?: string[];
}

export interface OfflineReferenceRecord {
  key: string;
  userId: string;
  kind: 'warehouses' | 'clients' | 'commodities' | 'inwards' | 'outwardStock';
  value: unknown;
  updatedAt: string;
}

export interface OfflineConflictResolution {
  requestId: string;
  userId: string;
  groupId: string;
  expectedVersion: number;
  action: 'merge' | 'separate' | 'change_lot';
  newLotNo?: string;
  targetDraftId?: string;
  targetLineIndex?: number;
  confirmDifferences?: boolean;
  deviceId: string;
  status: 'PENDING' | 'SYNCING' | 'FAILED';
  attempts: number;
  nextAttemptAt: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export type OfflineDbDiagnosticReporter = (
  event: 'stage-start' | 'stage-complete' | 'stage-failed' | 'stage-blocked',
  stage: string,
  details?: Record<string, unknown>,
) => void;

const DATABASE_NAME = 'bharatgodam-offline';
const DATABASE_VERSION = 4;

let databasePromise: Promise<IDBDatabase> | undefined;

function ensureObjectStore(
  database: IDBDatabase,
  transaction: IDBTransaction,
  name: string,
  keyPath: string,
  indexes: Array<{ name: string; keyPath: string | string[] }>,
): void {
  const store = database.objectStoreNames.contains(name)
    ? transaction.objectStore(name)
    : database.createObjectStore(name, { keyPath });

  indexes.forEach(({ name: indexName, keyPath: indexKeyPath }) => {
    if (!store.indexNames.contains(indexName)) {
      store.createIndex(indexName, indexKeyPath);
    }
  });
}

function openDatabase(
  reportDiagnostic?: OfflineDbDiagnosticReporter,
): Promise<IDBDatabase> {
  const stage = `indexedDB.open('${DATABASE_NAME}', ${DATABASE_VERSION})`;
  reportDiagnostic?.('stage-start', stage, { cachedConnection: Boolean(databasePromise) });
  if (typeof indexedDB === 'undefined') {
    const error = new Error('IndexedDB is not available in this browser.');
    reportDiagnostic?.('stage-failed', stage, { errorName: error.name, errorMessage: error.message });
    return Promise.reject(error);
  }

  if (!databasePromise) {
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      let blockedTimeout: number | undefined;
      let settled = false;

      request.onupgradeneeded = () => {
        const database = request.result;
        const transaction = request.transaction;
        if (!transaction) throw new Error('Offline database upgrade transaction is unavailable.');

        ensureObjectStore(database, transaction, 'auth', 'userId', []);
        ensureObjectStore(database, transaction, 'references', 'key', [
          { name: 'byUser', keyPath: 'userId' },
          { name: 'byUserAndKind', keyPath: ['userId', 'kind'] },
        ]);
        ensureObjectStore(database, transaction, 'transactions', 'transactionId', [
          { name: 'byUser', keyPath: 'userId' },
          { name: 'byUserAndStatus', keyPath: ['userId', 'status'] },
          { name: 'byUserAndNextAttempt', keyPath: ['userId', 'nextAttemptAt'] },
        ]);
        ensureObjectStore(database, transaction, 'resolutions', 'requestId', [
          { name: 'byUser', keyPath: 'userId' },
          { name: 'byUserAndNextAttempt', keyPath: ['userId', 'nextAttemptAt'] },
        ]);
      };

      request.onsuccess = () => {
        const database = request.result;
        if (settled) {
          database.close();
          return;
        }
        settled = true;
        if (blockedTimeout !== undefined) window.clearTimeout(blockedTimeout);
        const resetConnection = () => {
          if (databasePromise === cachedOpening) databasePromise = undefined;
        };
        database.onclose = resetConnection;
        database.onversionchange = () => {
          database.close();
          resetConnection();
        };
        resolve(database);
      };
      request.onerror = () => {
        if (settled) return;
        settled = true;
        if (blockedTimeout !== undefined) window.clearTimeout(blockedTimeout);
        reject(request.error ?? new Error('Unable to open the offline database.'));
      };
      request.onblocked = () => {
        if (blockedTimeout !== undefined || settled) return;
        reportDiagnostic?.('stage-blocked', stage, { timeoutMs: 5000 });
        blockedTimeout = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error('OFFLINE_DATABASE_BLOCKED'));
        }, 5000);
      };
    });
    const cachedOpening = opening.catch((error: unknown) => {
      if (databasePromise === cachedOpening) databasePromise = undefined;
      throw error;
    });
    databasePromise = cachedOpening;
  }

  return databasePromise.then(
    (database) => {
      reportDiagnostic?.('stage-complete', stage, {
        version: database.version,
        objectStores: [...database.objectStoreNames],
      });
      return database;
    },
    (error: unknown) => {
      reportDiagnostic?.('stage-failed', stage, {
        errorName: error instanceof Error ? error.name : 'UnknownError',
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      throw error;
    },
  );
}

export function getOfflineStorageErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message === 'OFFLINE_DATABASE_BLOCKED') {
    return 'Offline storage needs an update. Close other Bharatgodam tabs on this device, then reload.';
  }

  if (message === 'IndexedDB is not available in this browser.') {
    return 'This browser has blocked offline storage. Allow site data for this secure site, then reload.';
  }

  const name = error && typeof error === 'object' && 'name' in error &&
    typeof error.name === 'string'
    ? error.name
    : '';
  if (name === 'SecurityError' || name === 'NotAllowedError') {
    return 'The browser blocked local storage. Allow site data for this secure site, then reload.';
  }
  if (name === 'QuotaExceededError') {
    return 'This device is out of browser storage. Free some space, then reload.';
  }
  if (name === 'InvalidStateError' || name === 'UnknownError') {
    return 'The browser could not access offline storage. Close other Bharatgodam tabs and reload.';
  }
  if (name === 'VersionError' || name === 'NotFoundError' || name === 'AbortError') {
    return `Offline storage could not be upgraded (${name}). Reconnect, close other Bharatgodam tabs, and reload.`;
  }
  if (name && name !== 'Error') {
    return `Offline storage is unavailable (${name}). Allow site data for this secure site, then reload.`;
  }
  return 'Offline storage could not be opened on this device. Allow site data and reload.';
}

function requestResult<T>(request: IDBRequest<T>, transaction: IDBTransaction): Promise<T> {
  return new Promise((resolve, reject) => {
    let requestCompleted = false;
    let result: T;
    request.onsuccess = () => {
      requestCompleted = true;
      result = request.result;
    };
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
    transaction.oncomplete = () => {
      if (requestCompleted) resolve(result);
      else reject(new Error('IndexedDB transaction completed before its request.'));
    };
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction was aborted.'));
  });
}

export async function saveAuthSnapshot(snapshot: OfflineAuthSnapshot): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction('auth', 'readwrite');
  transaction.objectStore('auth').put(snapshot);
  await transactionDone(transaction);
}

export async function clearAuthSnapshots(): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction('auth', 'readwrite');
  transaction.objectStore('auth').clear();
  await transactionDone(transaction);
}

export async function getAuthSnapshot(userId: string): Promise<OfflineAuthSnapshot | undefined> {
  const database = await openDatabase();
  const transaction = database.transaction('auth', 'readonly');
  return requestResult(transaction.objectStore('auth').get(userId), transaction);
}

export async function getLatestAuthSnapshot(
  reportDiagnostic?: OfflineDbDiagnosticReporter,
): Promise<OfflineAuthSnapshot | undefined> {
  const database = await openDatabase(reportDiagnostic);
  const stage = 'IDB auth.getAll()';
  reportDiagnostic?.('stage-start', stage);
  try {
    const transaction = database.transaction('auth', 'readonly');
    const snapshots = await requestResult(transaction.objectStore('auth').getAll(), transaction);
    reportDiagnostic?.('stage-complete', stage, { recordCount: snapshots.length });
    return snapshots.sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt),
    )[0];
  } catch (error: unknown) {
    reportDiagnostic?.('stage-failed', stage, {
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export async function saveOfflineBootstrapData(
  userId: string,
  data: {
    warehouses: unknown[];
    clients: unknown[];
    commodities: unknown[];
    inwards: unknown[];
    outwardStock: unknown[];
  },
): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction('references', 'readwrite');
  const store = transaction.objectStore('references');
  const keysRequest = store.index('byUser').getAllKeys(IDBKeyRange.only(userId));

  keysRequest.onsuccess = () => {
    keysRequest.result.forEach((key) => store.delete(key));
    const updatedAt = new Date().toISOString();
    for (const [kind, values] of Object.entries(data) as Array<
      [OfflineReferenceRecord['kind'], unknown[]]
    >) {
      values.forEach((value, index) => {
        store.put({
          key: `${userId}:${kind}:${index}`,
          userId,
          kind,
          value,
          updatedAt,
        } satisfies OfflineReferenceRecord);
      });
    }
  };
  keysRequest.onerror = () => transaction.abort();
  await transactionDone(transaction);
}

export async function getReferenceRecords<T>(
  userId: string,
  kind: OfflineReferenceRecord['kind'],
  reportDiagnostic?: OfflineDbDiagnosticReporter,
): Promise<T[]> {
  const database = await openDatabase(reportDiagnostic);
  const stage = `IDB references.byUserAndKind.getAll('${kind}')`;
  reportDiagnostic?.('stage-start', stage);
  try {
    const transaction = database.transaction('references', 'readonly');
    const records = await requestResult(
      transaction.objectStore('references').index('byUserAndKind').getAll(
        IDBKeyRange.only([userId, kind]),
      ),
      transaction,
    ) as OfflineReferenceRecord[];
    const values = records.map((record) => record.value as T);
    reportDiagnostic?.('stage-complete', stage, { recordCount: values.length });
    return values;
  } catch (error: unknown) {
    reportDiagnostic?.('stage-failed', stage, {
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export async function enqueueOfflineTransaction(
  entry: Omit<OfflineTransaction, 'status' | 'createdAt' | 'updatedAt' | 'attempts' | 'nextAttemptAt'> & {
    status?: OfflineTransactionStatus;
  },
): Promise<OfflineTransaction> {
  const now = new Date().toISOString();
  const transactionEntry: OfflineTransaction = {
    ...entry,
    status: entry.status ?? 'PENDING_SYNC',
    createdAt: now,
    updatedAt: now,
    attempts: 0,
    nextAttemptAt: now,
    draftSyncState: entry.draftSyncState ?? 'PENDING_SYNC',
  };
  const database = await openDatabase();
  const transaction = database.transaction('transactions', 'readwrite');
  transaction.objectStore('transactions').add(transactionEntry);
  await transactionDone(transaction);
  return transactionEntry;
}

export function getOfflineDeviceId(): string {
  const key = 'bharatgodam-offline-device-id';
  const existing = window.localStorage.getItem(key);
  if (existing) return existing;
  const deviceId = crypto.randomUUID();
  window.localStorage.setItem(key, deviceId);
  return deviceId;
}

export async function enqueueConflictResolution(
  action: Omit<OfflineConflictResolution, 'status' | 'attempts' | 'nextAttemptAt' | 'createdAt' | 'updatedAt'>,
): Promise<OfflineConflictResolution> {
  const now = new Date().toISOString();
  const entry: OfflineConflictResolution = {
    ...action,
    status: 'PENDING',
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now,
    updatedAt: now,
  };
  const database = await openDatabase();
  const transaction = database.transaction('resolutions', 'readwrite');
  transaction.objectStore('resolutions').put(entry);
  await transactionDone(transaction);
  return entry;
}

export async function getOfflineConflictResolutions(
  userId: string,
): Promise<OfflineConflictResolution[]> {
  const database = await openDatabase();
  const transaction = database.transaction('resolutions', 'readonly');
  return requestResult(
    transaction.objectStore('resolutions').index('byUser').getAll(userId),
    transaction,
  );
}

export async function updateConflictResolution(
  requestId: string,
  update: Partial<OfflineConflictResolution>,
): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction('resolutions', 'readwrite');
  const store = transaction.objectStore('resolutions');
  const request = store.get(requestId);
  request.onsuccess = () => {
    if (!request.result) {
      transaction.abort();
      return;
    }
    store.put({ ...request.result, ...update, updatedAt: new Date().toISOString() });
  };
  await transactionDone(transaction);
}

export async function deleteConflictResolution(requestId: string): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction('resolutions', 'readwrite');
  transaction.objectStore('resolutions').delete(requestId);
  await transactionDone(transaction);
}

export async function getOfflineTransactions(
  userId: string,
  reportDiagnostic?: OfflineDbDiagnosticReporter,
): Promise<OfflineTransaction[]> {
  const database = await openDatabase(reportDiagnostic);
  const stage = 'IDB transactions.byUser.getAll()';
  reportDiagnostic?.('stage-start', stage);
  try {
    const transaction = database.transaction('transactions', 'readonly');
    const entries = await requestResult(
      transaction.objectStore('transactions').index('byUser').getAll(userId),
      transaction,
    );
    reportDiagnostic?.('stage-complete', stage, { recordCount: entries.length });
    return entries;
  } catch (error: unknown) {
    reportDiagnostic?.('stage-failed', stage, {
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export async function mergeSharedOfflineDrafts(
  userId: string,
  drafts: SharedOfflineDraft[],
  allowedTypes: OfflineTransaction['type'][],
  submittedTransactionIds: string[] = [],
  pendingSyncStates: SharedOfflinePendingState[] = [],
  deletedTransactionIds: string[] = [],
): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction('transactions', 'readwrite');
  const store = transaction.objectStore('transactions');
  const done = transactionDone(transaction);
  const request = store.index('byUser').getAll(userId);

  request.onsuccess = () => {
    const localEntries = request.result as OfflineTransaction[];
    const localById = new Map(localEntries.map((entry) => [entry.transactionId, entry]));
    const submittedIds = new Set(submittedTransactionIds);
    const deletedIds = new Set(deletedTransactionIds);
    const sharedDraftsById = new Map<string, SharedOfflineDraft>();
    const pendingById = new Map<string, SharedOfflinePendingState>();
    const currentDeviceId = getOfflineDeviceId();

    localEntries.forEach((entry) => {
      if (submittedIds.has(entry.transactionId)) {
        store.put({
          ...entry,
          draftSyncState: 'SYNCED',
          draftSyncError: undefined,
          serverSubmitted: true,
        } satisfies OfflineTransaction);
      } else if (deletedIds.has(entry.transactionId)) {
        store.put({
          ...entry,
          deleted: true,
          isDeleted: true,
          remotePendingOnly: false,
          draftSyncState: 'SYNCED',
          draftSyncError: undefined,
        } satisfies OfflineTransaction);
      }
    });

    drafts.forEach((draft) => {
      if (
        !allowedTypes.includes(draft.type) ||
        submittedIds.has(draft.transactionId) ||
        deletedIds.has(draft.transactionId)
      ) return;
      sharedDraftsById.set(draft.transactionId, draft);
      const local = localById.get(draft.transactionId);
      if (local?.deleted) return;

      const localHasUnsharedChanges = Boolean(
        local &&
        !local.remotePendingOnly &&
        local.draftSyncState !== 'SYNCED',
      );
      if (localHasUnsharedChanges && local) {
        const staleRevision = local.serverRevision !== undefined &&
          local.serverRevision !== draft.revision;
        store.put({
          ...local,
          status: 'DRAFT',
          serverStatus: draft.status,
          conflictGroupIds: draft.conflictGroupIds || [],
          lotEntries: draft.lotEntries || [],
          createdByDevice: draft.createdByDevice,
          updatedByDevice: draft.updatedByDevice,
          draftSyncState: staleRevision ? 'FAILED' : local.draftSyncState,
          draftSyncError: staleRevision
            ? 'This Draft was updated on another device. Your local changes were retained; reload before syncing.'
            : local.draftSyncError,
        } satisfies OfflineTransaction);
        return;
      }

      store.put({
        transactionId: draft.transactionId,
        userId,
        type: draft.type,
        payload: draft.payload,
        status: 'DRAFT',
        createdAt: draft.createdAt,
        updatedAt: draft.updatedAt,
        attempts: local?.attempts ?? 0,
        nextAttemptAt: local?.nextAttemptAt ?? draft.updatedAt,
        draftSyncState: 'SYNCED',
        serverRevision: draft.revision,
        serverStatus: draft.status,
        conflictGroupIds: draft.conflictGroupIds || [],
        lotEntries: draft.lotEntries || [],
        createdByDevice: draft.createdByDevice,
        updatedByDevice: draft.updatedByDevice,
        deviceId: local?.deviceId || getOfflineDeviceId(),
        warehouseId: local?.warehouseId,
        remotePendingOnly: false,
      } satisfies OfflineTransaction);
    });

    pendingSyncStates.forEach((state) => {
      if (
        !allowedTypes.includes(state.type) ||
        submittedIds.has(state.transactionId) ||
        deletedIds.has(state.transactionId)
      ) return;
      pendingById.set(state.transactionId, state);
      const local = localById.get(state.transactionId);
      if (local?.deleted) return;
      const draftSyncState = state.status === 'FAILED'
        ? 'FAILED'
        : state.status === 'SYNCING'
          ? 'SYNCING'
          : 'PENDING_SYNC';
      const sharedDraft = sharedDraftsById.get(state.transactionId);
      if (sharedDraft) {
        const staleRevision = Boolean(
          local &&
          local.draftSyncState !== 'SYNCED' &&
          local.serverRevision !== undefined &&
          local.serverRevision !== sharedDraft.revision,
        );
        store.put({
          ...(local || {
            transactionId: sharedDraft.transactionId,
            userId,
            type: sharedDraft.type,
            payload: sharedDraft.payload,
            status: 'DRAFT' as const,
            createdAt: sharedDraft.createdAt,
            updatedAt: sharedDraft.updatedAt,
            attempts: 0,
            nextAttemptAt: sharedDraft.updatedAt,
            serverRevision: sharedDraft.revision,
            serverStatus: sharedDraft.status,
            conflictGroupIds: sharedDraft.conflictGroupIds || [],
            lotEntries: sharedDraft.lotEntries || [],
            createdByDevice: sharedDraft.createdByDevice,
            updatedByDevice: sharedDraft.updatedByDevice,
          }),
          draftSyncState: staleRevision ? 'FAILED' : draftSyncState,
          draftSyncError: staleRevision
            ? 'This Draft was updated on another device. Your local changes were retained; reload before syncing.'
            : state.status === 'FAILED'
              ? local?.draftSyncError || 'Draft payload is waiting for confirmation on its source device.'
              : local?.draftSyncError,
          deviceId: state.deviceId,
          warehouseId: local?.warehouseId || state.warehouseId,
          remotePendingOnly: state.deviceId !== currentDeviceId && (
            !local || local.draftSyncState === 'SYNCED' || local.remotePendingOnly === true
          ),
        } satisfies OfflineTransaction);
        return;
      }

      if (local) {
        store.put({
          ...local,
          draftSyncState,
          draftSyncError: state.status === 'FAILED'
            ? local.draftSyncError || 'Draft payload is waiting for confirmation on its source device.'
            : local.draftSyncError,
          warehouseId: local.warehouseId || state.warehouseId,
          remotePendingOnly: local.remotePendingOnly === true ||
            (state.deviceId !== currentDeviceId && local.draftSyncState === 'SYNCED'),
        } satisfies OfflineTransaction);
        return;
      }

      store.put({
        transactionId: state.transactionId,
        userId,
        type: state.type,
        payload: {},
        status: 'DRAFT',
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
        attempts: 0,
        nextAttemptAt: state.updatedAt,
        draftSyncState,
        deviceId: state.deviceId,
        warehouseId: state.warehouseId,
        remotePendingOnly: true,
      } satisfies OfflineTransaction);
    });

    localEntries.forEach((entry) => {
      if (
        entry.status === 'DRAFT' &&
        entry.draftSyncState === 'SYNCED' &&
        !entry.deleted &&
        !entry.serverSubmitted &&
        allowedTypes.includes(entry.type) &&
        !sharedDraftsById.has(entry.transactionId) &&
        !pendingById.has(entry.transactionId) &&
        !submittedIds.has(entry.transactionId) &&
        !deletedIds.has(entry.transactionId)
      ) {
        store.put({
          ...entry,
          draftSyncState: 'FAILED',
          draftSyncError: 'The server copy was not found. The local Draft was kept for recovery.',
        } satisfies OfflineTransaction);
      }
    });
  };
  request.onerror = () => transaction.abort();
  await done;
}

export async function deleteOfflineTransaction(transactionId: string): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction('transactions', 'readwrite');
  transaction.objectStore('transactions').delete(transactionId);
  await transactionDone(transaction);
}

export async function markOfflineDraftDeleted(transactionId: string): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction('transactions', 'readwrite');
  const store = transaction.objectStore('transactions');
  const request = store.get(transactionId);
  const done = transactionDone(transaction);

  request.onsuccess = () => {
    const entry = request.result as OfflineTransaction | undefined;
    if (!entry) {
      transaction.abort();
      return;
    }

    store.put({
      ...entry,
      deleted: true,
      draftSyncState: 'DELETE_PENDING',
      draftSyncError: undefined,
      updatedAt: new Date().toISOString(),
    });
  };
  request.onerror = () => transaction.abort();
  await done;
}

export async function claimOfflineTransactionForSubmit(
  transactionId: string,
  userId: string,
  type: OfflineTransaction['type'],
): Promise<OfflineTransaction | undefined> {
  const database = await openDatabase();
  const transaction = database.transaction('transactions', 'readwrite');
  const store = transaction.objectStore('transactions');
  const done = transactionDone(transaction);
  const request = store.get(transactionId);
  let claimed: OfflineTransaction | undefined;

  request.onsuccess = () => {
    const entry = request.result as OfflineTransaction | undefined;
    if (!entry || entry.userId !== userId || entry.type !== type || entry.serverSubmitted) return;

    const staleSync =
      entry.status === 'SYNCING' &&
      Date.now() - new Date(entry.updatedAt).getTime() > 5 * 60 * 1000;
    if (
      entry.status !== 'DRAFT' &&
      entry.status !== 'PENDING_SYNC' &&
      entry.status !== 'FAILED' &&
      !staleSync
    ) return;

    claimed = {
      ...entry,
      status: 'SYNCING',
      updatedAt: new Date().toISOString(),
    };
    store.put(claimed);
  };
  request.onerror = () => transaction.abort();
  await done;
  return claimed;
}

export async function claimOfflineInwardDraftForSubmit(
  transactionId: string,
  userId: string,
): Promise<OfflineTransaction | undefined> {
  return claimOfflineTransactionForSubmit(transactionId, userId, 'COLD_INWARD');
}

export async function countPendingTransactions(userId: string): Promise<number> {
  const entries = await getOfflineTransactions(userId);
  return entries.filter(
    (entry) =>
      !entry.deleted &&
      entry.status !== 'SYNCED' &&
      !(
        entry.status === 'DRAFT' &&
        entry.draftSyncState === 'SYNCED' &&
        !entry.lastError &&
        !entry.submissionUncertain
      ),
  ).length;
}

export async function countSavedDrafts(userId: string): Promise<number> {
  const entries = await getOfflineTransactions(userId);
  return entries.filter((entry) => !entry.deleted && entry.status === 'DRAFT').length;
}

export async function updateOfflineTransaction(
  transactionId: string,
  updates: Partial<OfflineTransaction>,
): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction('transactions', 'readwrite');
  const store = transaction.objectStore('transactions');
  const request = store.get(transactionId);
  const done = transactionDone(transaction);
  request.onsuccess = () => {
    if (!request.result) {
      transaction.abort();
      return;
    }
    store.put({
      ...request.result,
      ...updates,
      updatedAt: new Date().toISOString(),
    });
  };
  request.onerror = () => transaction.abort();
  await done;
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction was aborted.'));
  });
}
