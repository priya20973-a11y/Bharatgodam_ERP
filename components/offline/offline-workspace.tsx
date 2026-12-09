'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import ColdOutwardForm from '@/components/features/outward/cold-outward-form';
import StackQRScannerModal from '@/components/features/inward/stack-qr-scanner-modal';
import {
  enqueueOfflineTransaction,
  getLatestAuthSnapshot,
  getOfflineDeviceId,
  getOfflineTransactions,
  getReferenceRecords,
  getOfflineStorageErrorMessage,
  updateOfflineTransaction,
  type OfflineDbDiagnosticReporter,
  type OfflineAuthSnapshot,
  type OfflineTransaction,
} from '@/lib/offline-db';
import { submitOfflineTransactionDraft } from '@/lib/offline-inward-sync';
import {
  removeOfflineDraft,
  retryOfflineDraftSync,
  syncOfflineDrafts,
} from '@/lib/offline-draft-sync';
import { getInwardStackEntryMode, resolveColdInwardStackQr } from '@/lib/cold-inward-stack-qr';
import { useConnectivityStatus } from '@/components/providers/use-connectivity-status';
import { isExplicitlyLoggedOut } from '@/lib/offline-auth-state';

interface OfflineWarehouse {
  _id: string;
  name: string;
  warehouseId?: string;
  chambers?: Array<{
    name?: string;
    chamberNo?: number;
    floors?: Array<{
      name?: string;
      floorNo?: number;
      stacks?: Array<{ name?: string; stackNo?: number }>;
    }>;
  }>;
}

interface OfflineInward {
  _id: string;
  qrId?: string;
  lotNo?: string;
  quantityKg: number;
  bagsCount?: number;
  clientId: { _id?: string; name?: string } | string;
  commodityId: { _id?: string; name?: string } | string;
  warehouseId: { _id?: string; name?: string } | string;
  stackAllocations?: Array<Record<string, unknown>>;
  availableAllocations?: OfflineOutwardAllocation[];
  uniqueKey?: string;
  availableQty?: number;
  [key: string]: unknown;
}

interface OfflineOutwardAllocation {
  chamberName?: string;
  chamberNo?: number | string;
  floorNo?: number | string;
  stackNo?: number | string;
  allocatedWeight?: number;
  availableQty?: number;
  bagsCount?: number;
  [key: string]: unknown;
}

interface OfflineOutwardStockGroup {
  ownerId: string;
  isWarehouse: boolean;
  inwards: OfflineInward[];
}

interface OfflineStackAllocationDraft {
  id: string;
  chamberNo: string;
  floorNo: string;
  stackNo: string;
  stackQrText?: string;
  allocatedWeight: string;
  allocatedBags: string;
  calculationBasis?: 'weight' | 'bags';
}

interface OfflineWorkspaceDiagnostic {
  timestamp: string;
  event: string;
  deviceId: string;
  attemptId: string;
  elapsedMs: number;
  stage?: string;
  details?: Record<string, unknown>;
}

const OFFLINE_DIAGNOSTICS_STORAGE_KEY = 'bharatgodam-offline-workspace-diagnostics';
const MAX_OFFLINE_DIAGNOSTICS = 200;
const OFFLINE_AUTHORIZATION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function getOfflineAuthorizationExpiry(snapshot: OfflineAuthSnapshot): number {
  const updatedAt = Date.parse(snapshot.updatedAt);
  if (Number.isFinite(updatedAt)) {
    return updatedAt + OFFLINE_AUTHORIZATION_MAX_AGE_MS;
  }
  return Date.parse(snapshot.expiresAt);
}

function isOfflineWorkspaceDiagnostic(value: unknown): value is OfflineWorkspaceDiagnostic {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'timestamp' in value &&
    typeof value.timestamp === 'string' &&
    'event' in value &&
    typeof value.event === 'string' &&
    'deviceId' in value &&
    typeof value.deviceId === 'string' &&
    'attemptId' in value &&
    typeof value.attemptId === 'string' &&
    'elapsedMs' in value &&
    typeof value.elapsedMs === 'number',
  );
}

function readOfflineWorkspaceDiagnostics(): OfflineWorkspaceDiagnostic[] {
  try {
    const stored = window.localStorage.getItem(OFFLINE_DIAGNOSTICS_STORAGE_KEY);
    if (!stored) return [];
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) throw new Error('Stored offline diagnostics are not an array.');
    return parsed.filter(isOfflineWorkspaceDiagnostic).slice(-MAX_OFFLINE_DIAGNOSTICS);
  } catch (diagnosticsError) {
    console.warn('[OfflineWorkspace] Could not read saved diagnostics.', diagnosticsError);
    return [];
  }
}

function appendOfflineWorkspaceDiagnostic(
  entry: OfflineWorkspaceDiagnostic,
): OfflineWorkspaceDiagnostic[] {
  const updated = [...readOfflineWorkspaceDiagnostics(), entry].slice(-MAX_OFFLINE_DIAGNOSTICS);
  try {
    window.localStorage.setItem(OFFLINE_DIAGNOSTICS_STORAGE_KEY, JSON.stringify(updated));
  } catch (diagnosticsError) {
    console.warn('[OfflineWorkspace] Could not persist diagnostics on this device.', diagnosticsError);
  }
  return updated;
}

function getAverageWeightPerBag(netWeight: string, totalBags: string): number | undefined {
  const weight = Number(netWeight);
  const bags = Number(totalBags);
  if (!Number.isFinite(weight) || !(weight > 0) || !(bags > 0) || !Number.isInteger(bags)) {
    return undefined;
  }
  return weight / bags;
}

function formatAllocationWeight(weight: number): string {
  return Number.isFinite(weight) ? String(Number(weight.toFixed(6))) : '';
}

function formatAllocatedBags(bags: number): string {
  if (!Number.isFinite(bags)) return '';
  const nearestWhole = Math.round(bags);
  const precisionTolerance = Number.EPSILON * Math.max(1, Math.abs(bags)) * 8;
  return Math.abs(bags - nearestWhole) <= precisionTolerance
    ? String(nearestWhole)
    : String(bags);
}

function createEmptyStackAllocation(): OfflineStackAllocationDraft {
  return {
    id: crypto.randomUUID(),
    chamberNo: '',
    floorNo: '',
    stackNo: '',
    allocatedWeight: '',
    allocatedBags: '',
    calculationBasis: 'weight',
  };
}

function recordId(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && '_id' in value) {
    return String((value as { _id: unknown })._id);
  }
  return '';
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? value as Record<string, unknown>
    : {};
}

function formatOfflineCommodityDisplay(commodity: Record<string, unknown>): string {
  const name = String(commodity.name || '').trim();
  const variety = String(commodity.variety || commodity.type || '').trim();
  if (!name) return '';
  return variety ? `${name} (${variety})` : name;
}

interface SavedTransactionDisplayField {
  label: string;
  value: string;
}

interface SavedTransactionDisplay {
  title: string;
  summaryText: string;
  fields: SavedTransactionDisplayField[];
  allocations: string[];
}

function canUseOfflinePermission(
  user: OfflineAuthSnapshot,
  module: 'inward' | 'outward',
  action: 'view' | 'create' | 'edit' | 'delete' | 'post' = 'create',
): boolean {
  const role = user.role?.toUpperCase();
  if (role === 'ADMIN' || role === 'SUPER_ADMIN' || (role === 'WSP' && !user.isStaff)) {
    return true;
  }
  return user.isStaff === true && user.permissions?.[module]?.[action] === true;
}

function hasAnyOfflineModulePermission(
  user: OfflineAuthSnapshot,
  module: 'inward' | 'outward',
): boolean {
  return (
    canUseOfflinePermission(user, module, 'view') ||
    canUseOfflinePermission(user, module, 'create') ||
    canUseOfflinePermission(user, module, 'edit') ||
    canUseOfflinePermission(user, module, 'delete') ||
    canUseOfflinePermission(user, module, 'post')
  );
}

export default function OfflineWorkspace() {
  const router = useRouter();
  const [user, setUser] = useState<OfflineAuthSnapshot>();
  const [warehouses, setWarehouses] = useState<OfflineWarehouse[]>([]);
  const [clients, setClients] = useState<Array<Record<string, unknown>>>([]);
  const [commodities, setCommodities] = useState<Array<Record<string, unknown>>>([]);
  const [inwards, setInwards] = useState<OfflineInward[]>([]);
  const [outwardStock, setOutwardStock] = useState<OfflineOutwardStockGroup[]>([]);
  const [transactions, setTransactions] = useState<OfflineTransaction[]>([]);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [loading, setLoading] = useState(true);
  const isOnline = useConnectivityStatus();
  const [workspaceLoadAttempt, setWorkspaceLoadAttempt] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [syncingDrafts, setSyncingDrafts] = useState(false);
  const submittingRef = useRef(false);
  const [submittingDraftId, setSubmittingDraftId] = useState<string>();
  const [editingTransaction, setEditingTransaction] = useState<OfflineTransaction>();
  const [mode, setMode] = useState<'inward' | 'outward'>('inward');
  const [outwardFormResetVersion, setOutwardFormResetVersion] = useState(0);

  const [warehouseId, setWarehouseId] = useState('');
  const [inwardEntryMode, setInwardEntryMode] = useState<'MANUAL' | 'SCAN_QR'>('MANUAL');
  const [scanningStackIndex, setScanningStackIndex] = useState<number | null>(null);
  const [isStackScannerOpen, setIsStackScannerOpen] = useState(false);
  const [clientId, setClientId] = useState('');
  const [commodityId, setCommodityId] = useState('');
  const [lotNo, setLotNo] = useState('');
  const [truckNo, setTruckNo] = useState('');
  const [inwardWeight, setInwardWeight] = useState('');
  const [inwardBags, setInwardBags] = useState('');
  const [inwardStackAllocations, setInwardStackAllocations] = useState<OfflineStackAllocationDraft[]>([
    {
      id: 'initial-stack',
      chamberNo: '',
      floorNo: '',
      stackNo: '',
      allocatedWeight: '',
      allocatedBags: '',
      calculationBasis: 'weight',
    },
  ]);

  function resetInwardForm() {
    setWarehouseId('');
    setInwardEntryMode('MANUAL');
    setScanningStackIndex(null);
    setIsStackScannerOpen(false);
    setClientId('');
    setCommodityId('');
    setLotNo('');
    setTruckNo('');
    setInwardWeight('');
    setInwardBags('');
    setInwardStackAllocations([createEmptyStackAllocation()]);
  }

  const refreshTransactions = useCallback(async (
    userId: string,
    reportDiagnostic?: OfflineDbDiagnosticReporter,
  ) => {
    const savedTransactions = await getOfflineTransactions(userId, reportDiagnostic);
    setTransactions(savedTransactions);
    return savedTransactions;
  }, []);

  useEffect(() => {
    let active = true;
    let latestLoadAttempt = 0;
    async function loadWorkspace() {
      const loadAttempt = ++latestLoadAttempt;
      const startedAt = performance.now();
      let timedOut = false;
      let stage = "opening this device's offline database";
      let deviceId = 'unavailable';
      const attemptId = `${Date.now()}-${loadAttempt}`;
      let outcome: 'loading' | 'loaded' | 'failed' | 'timed-out' | 'superseded' = 'loading';
      const pendingStages = new Set<string>();
      const log = (event: string, details: Record<string, unknown> = {}) => {
        const { stage: eventStage, ...eventDetails } = details;
        if (typeof eventStage === 'string') {
          if (event === 'stage-start') pendingStages.add(eventStage);
          if (event === 'stage-complete' || event === 'stage-failed') {
            pendingStages.delete(eventStage);
          }
        }
        const entry: OfflineWorkspaceDiagnostic = {
          timestamp: new Date().toISOString(),
          event,
          deviceId,
          attemptId,
          elapsedMs: Math.round(performance.now() - startedAt),
          ...(typeof eventStage === 'string' ? { stage: eventStage } : {}),
          ...(Object.keys(eventDetails).length > 0 ? { details: eventDetails } : {}),
        };
        appendOfflineWorkspaceDiagnostic(entry);
        const logDetails = {
          ...entry,
          ...eventDetails,
        };
        if (event === 'stage-failed' || event === 'initialization-timeout' ||
          event === 'initialization-failed' || event === 'authorization-unavailable') {
          console.error(`[OfflineWorkspace] ${event}`, logDetails);
        } else {
          console.info(`[OfflineWorkspace] ${event}`, logDetails);
        }
      };
      try {
        deviceId = getOfflineDeviceId();
      } catch (deviceIdError) {
        log('device-id-unavailable', {
          errorName: deviceIdError instanceof Error ? deviceIdError.name : 'UnknownError',
          errorMessage: deviceIdError instanceof Error ? deviceIdError.message : String(deviceIdError),
        });
      }
      async function runStage<T>(name: string, operation: () => Promise<T>): Promise<T> {
        stage = name;
        log('stage-start', { stage: name });
        try {
          const result = await operation();
          log('stage-complete', {
            stage: name,
            ...(Array.isArray(result) ? { recordCount: result.length } : {}),
          });
          return result;
        } catch (stageError) {
          log('stage-failed', {
            stage: name,
            errorName: stageError instanceof Error ? stageError.name : 'UnknownError',
            errorMessage: stageError instanceof Error ? stageError.message : String(stageError),
          });
          throw stageError;
        }
      }
      setLoading(true);
      setError(undefined);
      log('initialization-start', {
        navigatorOnline: navigator.onLine,
        origin: location.origin,
        userAgent: navigator.userAgent,
      });
      const loadingTimeoutId = window.setTimeout(() => {
        if (!active || loadAttempt !== latestLoadAttempt) return;
        timedOut = true;
        outcome = 'timed-out';
        setLoading(false);
        log('initialization-timeout', {
          stage,
          pendingStages: [...pendingStages],
        });
        setError(`Offline workspace initialization timed out while ${stage}. Reconnect and use Try again; if this repeats, close other Bharatgodam tabs on this device and reload.`);
      }, 10_000);
      const reportDatabaseStage: OfflineDbDiagnosticReporter = (event, name, details) => {
        log(event, { stage: name, ...details });
      };
      try {
        if (isExplicitlyLoggedOut()) {
          outcome = 'failed';
          window.location.replace('/');
          return;
        }
        const snapshot = await runStage(
          'getLatestAuthSnapshot() — saved offline authorization',
          () => getLatestAuthSnapshot(reportDatabaseStage),
        );
        if (!active || loadAttempt !== latestLoadAttempt || timedOut) return;
        const offlineExpiresAt = snapshot
          ? getOfflineAuthorizationExpiry(snapshot)
          : Number.NaN;
        const authorizationExpired = !Number.isFinite(offlineExpiresAt) ||
          offlineExpiresAt <= Date.now();
        if (!snapshot || authorizationExpired) {
          outcome = 'failed';
          log('authorization-unavailable', {
            snapshotFound: Boolean(snapshot),
            expired: Boolean(snapshot && authorizationExpired),
            serverSessionExpiresAt: snapshot?.expiresAt ?? null,
            offlineAuthorizationExpiresAt: Number.isFinite(offlineExpiresAt)
              ? new Date(offlineExpiresAt).toISOString()
              : null,
          });
          setError(snapshot
            ? "This device's offline authorization has expired. Reconnect and sign in on this device to restore offline access."
            : 'This device has no saved offline authorization. Reconnect and sign in on this device, then wait for its offline data to finish downloading.');
          return;
        }
        if (snapshot.storagePlan !== 'COLD') {
          outcome = 'failed';
          setError('Offline workspace is only available for Cold Storage accounts.');
          return;
        }
        const [cachedWarehouses, cachedClients, cachedCommodities, cachedInwards, cachedOutwardStock] =
          await Promise.all([
            runStage("getReferenceRecords('warehouses')", () =>
              getReferenceRecords<OfflineWarehouse>(snapshot.userId, 'warehouses', reportDatabaseStage)),
            runStage("getReferenceRecords('clients')", () =>
              getReferenceRecords<Record<string, unknown>>(snapshot.userId, 'clients', reportDatabaseStage)),
            runStage("getReferenceRecords('commodities')", () =>
              getReferenceRecords<Record<string, unknown>>(snapshot.userId, 'commodities', reportDatabaseStage)),
            runStage("getReferenceRecords('inwards')", () =>
              getReferenceRecords<OfflineInward>(snapshot.userId, 'inwards', reportDatabaseStage)),
            runStage("getReferenceRecords('outwardStock')", () =>
              getReferenceRecords<OfflineOutwardStockGroup>(snapshot.userId, 'outwardStock', reportDatabaseStage)),
          ]);
        if (!active || loadAttempt !== latestLoadAttempt || timedOut) return;
        setUser(snapshot);
        setWarehouses(cachedWarehouses);
        if (cachedWarehouses.length === 1) {
          setWarehouseId((current) => current || cachedWarehouses[0]._id);
        }
        setClients(cachedClients);
        setCommodities(cachedCommodities);
        setInwards(cachedInwards);
        setOutwardStock(cachedOutwardStock);
        await runStage('getOfflineTransactions(userId) — locally saved transactions', () =>
          refreshTransactions(snapshot.userId, reportDatabaseStage));
        outcome = 'loaded';
      } catch (loadError) {
        outcome = timedOut ? 'timed-out' : 'failed';
        log('initialization-failed', {
          stage,
          errorName: loadError instanceof Error ? loadError.name : 'UnknownError',
          errorMessage: loadError instanceof Error ? loadError.message : String(loadError),
        });
        if (active && loadAttempt === latestLoadAttempt && !timedOut) {
          setError(`Offline workspace could not load while ${stage}. ${getOfflineStorageErrorMessage(loadError)}`);
        }
      } finally {
        window.clearTimeout(loadingTimeoutId);
        if (!active || loadAttempt !== latestLoadAttempt) outcome = 'superseded';
        log('initialization-finished', { outcome });
        if (active && loadAttempt === latestLoadAttempt && !timedOut) setLoading(false);
      }
    }
    const reloadAfterCacheUpdate = () => void loadWorkspace();
    window.addEventListener('offline-workspace-data-updated', reloadAfterCacheUpdate);
    void loadWorkspace();
    return () => {
      active = false;
      window.removeEventListener('offline-workspace-data-updated', reloadAfterCacheUpdate);
    };
  }, [refreshTransactions, workspaceLoadAttempt]);

  useEffect(() => {
    if (!user) return;
    const refresh = () => void refreshTransactions(user.userId);
    window.addEventListener('offline-transactions-updated', refresh);
    return () => window.removeEventListener('offline-transactions-updated', refresh);
  }, [refreshTransactions, user]);

  const selectedWarehouse = warehouses.find((warehouse) => warehouse._id === warehouseId);
  const cachedOutwardItemCount = outwardStock.reduce(
    (count, group) => count + group.inwards.length,
    0,
  );
  const hasOfflinePermission = user
    ? hasAnyOfflineModulePermission(user, 'inward') || hasAnyOfflineModulePermission(user, 'outward')
    : false;
  const canShowInwardForm = user
    ? (editingTransaction?.type === 'COLD_INWARD'
      ? canUseOfflinePermission(user, 'inward', 'edit')
      : canUseOfflinePermission(user, 'inward', 'create'))
    : false;
  const canShowOutwardForm = user
    ? (editingTransaction?.type === 'COLD_OUTWARD'
      ? canUseOfflinePermission(user, 'outward', 'edit')
      : canUseOfflinePermission(user, 'outward', 'create'))
    : false;
  const activeMode: 'inward' | 'outward' =
    !canShowInwardForm && canShowOutwardForm && mode === 'inward'
      ? 'outward'
      : !canShowOutwardForm && canShowInwardForm && mode === 'outward'
        ? 'inward'
        : mode;
  const visibleTransactions = transactions.filter((transaction) => {
    if (!user || transaction.deleted) return false;
    return hasAnyOfflineModulePermission(
      user,
      transaction.type === 'COLD_INWARD' ? 'inward' : 'outward',
    );
  });
  const pendingCount = new Set(visibleTransactions.filter((transaction) =>
    transaction.status !== 'SYNCED' &&
    !(
      transaction.status === 'DRAFT' &&
      transaction.draftSyncState === 'SYNCED' &&
      !transaction.lastError &&
      !transaction.submissionUncertain
    ),
  ).map((transaction) => transaction.transactionId)).size;
  const averageWeightPerBag = getAverageWeightPerBag(inwardWeight, inwardBags);
  const allocatedBagsTotal = inwardStackAllocations.reduce(
    (total, allocation) => total + (Number(allocation.allocatedBags) || 0),
    0,
  );
  const allocatedWeightTotal = inwardStackAllocations.reduce(
    (total, allocation) => total + (Number(allocation.allocatedWeight) || 0),
    0,
  );
  const fractionalAllocationIndex = inwardStackAllocations.findIndex(
    (allocation) => allocation.allocatedBags !== '' &&
      !Number.isInteger(Number(allocation.allocatedBags)),
  );
  const allocationsExceedTotals = inwardStackAllocations.length > 1 &&
    ((Number.isInteger(Number(inwardBags)) && allocatedBagsTotal > Number(inwardBags)) ||
      (Number(inwardWeight) > 0 && allocatedWeightTotal > Number(inwardWeight) + 0.000001));
  const uploadableDraftCount = new Set(visibleTransactions.filter((transaction) =>
    transaction.type === 'COLD_INWARD' || transaction.type === 'COLD_OUTWARD'
      ? transaction.status === 'DRAFT' &&
        !transaction.serverSubmitted &&
        !transaction.remotePendingOnly &&
        transaction.draftSyncState !== 'SYNCED'
      : false,
  ).map((transaction) => transaction.transactionId)).size;

  const outwardInwardLookup = useMemo(() => {
    const map = new Map<string, OfflineInward>();
    inwards.forEach((inward) => map.set(String(inward._id), inward));
    outwardStock.forEach((group) => {
      group.inwards.forEach((inward) => map.set(String(inward._id), inward));
    });
    return map;
  }, [inwards, outwardStock]);

  function resolveWarehouseName(value: unknown): string {
    if (value && typeof value === 'object' && 'name' in value && typeof (value as { name?: unknown }).name === 'string') {
      return String((value as { name: string }).name).trim();
    }
    const id = recordId(value);
    if (!id) return '';
    return warehouses.find((warehouse) => String(warehouse._id) === id)?.name?.trim() || '';
  }

  function resolveClientName(value: unknown): string {
    if (value && typeof value === 'object') {
      const obj = value as { name?: unknown; companyName?: unknown };
      const embedded = String(obj.name || obj.companyName || '').trim();
      if (embedded) return embedded;
    }
    const id = recordId(value);
    if (!id) return '';
    const client = clients.find((entry) => String(entry._id) === id);
    if (client) {
      return String(client.name || client.companyName || '').trim();
    }
    return warehouses.find((warehouse) => String(warehouse._id) === id)?.name?.trim() || '';
  }

  function resolveCommodityName(value: unknown): string {
    if (value && typeof value === 'object' && 'name' in value) {
      return formatOfflineCommodityDisplay(value as Record<string, unknown>);
    }
    const id = recordId(value);
    if (!id) return '';
    const commodity = commodities.find((entry) => String(entry._id) === id);
    return commodity ? formatOfflineCommodityDisplay(commodity) : '';
  }

  function formatSavedTransactionDisplay(transaction: OfflineTransaction): SavedTransactionDisplay {
    const typeLabel = transaction.type.replace('COLD_', '');
    if (transaction.remotePendingOnly) {
      return {
        title: typeLabel,
        summaryText: '',
        fields: [],
        allocations: [],
      };
    }

    const payload = asRecord(transaction.payload);
    const fields: SavedTransactionDisplayField[] = [];
    const allocations: string[] = [];
    const addField = (label: string, rawValue: unknown) => {
      const value = typeof rawValue === 'number'
        ? (Number.isFinite(rawValue) ? String(rawValue) : '')
        : String(rawValue ?? '').trim();
      if (value) fields.push({ label, value });
    };

    if (transaction.type === 'COLD_INWARD') {
      const common = asRecord(payload.common);
      const clientLines = Array.isArray(payload.clients) ? payload.clients.map(asRecord) : [];
      const warehouseName = resolveWarehouseName(payload.warehouseId || common.warehouseId);
      const commonCommodity = resolveCommodityName(common.commodityId);
      const dateValue = String(common.date || '').trim();
      const truckNo = String(common.truckNo || '').trim();
      const lotNos: string[] = [];
      const clientNames: string[] = [];
      const commodityNames: string[] = [];
      let totalWeight = 0;
      let totalBags = 0;

      clientLines.forEach((line) => {
        const clientName = resolveClientName(line.clientId);
        if (clientName && !clientNames.includes(clientName)) clientNames.push(clientName);
        const commodityName = resolveCommodityName(line.commodityId) || commonCommodity;
        if (commodityName && !commodityNames.includes(commodityName)) commodityNames.push(commodityName);
        const lotNo = String(line.lotNo || '').trim();
        if (lotNo && !lotNos.includes(lotNo)) lotNos.push(lotNo);

        const stacks = Array.isArray(line.stacks) ? line.stacks.map(asRecord) : [];
        let lineWeight = 0;
        let lineBags = 0;
        stacks.forEach((stack) => {
          const stackWeight = Number(stack.allocatedWeight) || 0;
          const stackBags = Number(stack.allocatedBags ?? stack.bagsCount) || 0;
          lineWeight += stackWeight;
          lineBags += stackBags;
          const chamberLabel = String(stack.chamberName || (stack.chamberNo ? `Chamber ${stack.chamberNo}` : '')).trim();
          const floorLabel = stack.floorNo !== undefined && stack.floorNo !== '' ? `Floor ${stack.floorNo}` : '';
          const rackLabel = stack.stackNo !== undefined && stack.stackNo !== '' ? `Stack ${stack.stackNo}` : '';
          const location = [chamberLabel, floorLabel, rackLabel].filter(Boolean).join(' · ');
          const metrics = [
            stackWeight > 0 ? `${formatAllocationWeight(stackWeight)} kg` : '',
            stackBags > 0 ? `${stackBags} bags` : '',
          ].filter(Boolean).join(', ');
          if (location || metrics) {
            allocations.push([lotNo ? `Lot ${lotNo}` : '', location, metrics].filter(Boolean).join(' — '));
          }
        });

        if (lineWeight === 0) {
          const gross = Number(common.grossWeight) || 0;
          const empty = Number(common.emptyWeight) || 0;
          lineWeight = Number(line.quantityKg) || (gross > empty ? gross - empty : gross) || 0;
        }
        if (lineBags === 0) {
          lineBags = Number(line.bagsCount) || 0;
        }
        totalWeight += lineWeight;
        totalBags += lineBags;
      });

      addField('Lot No', lotNos.join(', '));
      addField('Client', clientNames.join(', '));
      addField('Commodity', commodityNames.join(', '));
      addField('Warehouse', warehouseName);
      addField('Date', dateValue);
      addField('Truck No', truckNo);
      if (totalWeight > 0) addField('Weight', `${formatAllocationWeight(totalWeight)} kg`);
      if (totalBags > 0) addField('Bags', totalBags);

      const headerParts = [typeLabel, lotNos.join(', '), clientNames.join(', '), truckNo].filter(Boolean);
      const summaryParts = [
        warehouseName,
        commodityNames.join(', '),
        totalWeight > 0 ? `${formatAllocationWeight(totalWeight)} kg` : '',
        totalBags > 0 ? `${totalBags} bags` : '',
        dateValue,
      ].filter(Boolean);

      return {
        title: headerParts.join(' · '),
        summaryText: summaryParts.join(' · '),
        fields,
        allocations,
      };
    }

    const items = Array.isArray(payload.items) ? payload.items.map(asRecord) : [];
    const dateValue = String(payload.date || '').trim();
    const truckNo = String(payload.truckNo || '').trim();
    const lotNos: string[] = [];
    const clientNames: string[] = [];
    const commodityNames: string[] = [];
    const warehouseNames: string[] = [];
    let totalWeight = 0;
    let totalBags = 0;

    const topClient = resolveClientName(payload.clientId) || String(payload.carryOverClientName || '').trim();
    if (topClient) clientNames.push(topClient);

    items.forEach((item) => {
      const cachedInward = outwardInwardLookup.get(recordId(item.inwardId));
      const lotNo = String(item.lotNo || item.lotNumber || cachedInward?.lotNo || '').trim();
      if (lotNo && !lotNos.includes(lotNo)) lotNos.push(lotNo);
      const warehouseName = resolveWarehouseName(item.warehouseId || cachedInward?.warehouseId);
      if (warehouseName && !warehouseNames.includes(warehouseName)) warehouseNames.push(warehouseName);
      const clientName = resolveClientName(item.clientId || cachedInward?.clientId);
      if (clientName && !clientNames.includes(clientName)) clientNames.push(clientName);
      const commodityName = resolveCommodityName(item.commodityId || cachedInward?.commodityId);
      if (commodityName && !commodityNames.includes(commodityName)) commodityNames.push(commodityName);

      const itemWeight = Number(item.quantityKg) || 0;
      const itemBags = Number(item.totalBags ?? item.bagsCount) || 0;
      totalWeight += itemWeight;
      totalBags += itemBags;

      const chamberLabel = String(item.chamberName || (item.chamberNo ? `Chamber ${item.chamberNo}` : '')).trim();
      const floorLabel = String(item.floorName || (item.floorNo ? `Floor ${item.floorNo}` : '')).trim();
      const rackLabel = String(item.stackName || (item.stackNo ? `Stack ${item.stackNo}` : '')).trim();
      const location = [chamberLabel, floorLabel, rackLabel].filter(Boolean).join(' · ');
      const metrics = [
        itemWeight > 0 ? `${formatAllocationWeight(itemWeight)} kg` : '',
        itemBags > 0 ? `${itemBags} bags` : '',
      ].filter(Boolean).join(', ');
      const itemText = [lotNo ? `Lot ${lotNo}` : '', commodityName, location, metrics].filter(Boolean).join(' — ');
      if (itemText) allocations.push(itemText);
    });

    addField('Lot No', lotNos.join(', '));
    addField('Client', clientNames.join(', '));
    addField('Commodity', commodityNames.join(', '));
    addField('Warehouse', warehouseNames.join(', '));
    addField('Date', dateValue);
    addField('Truck No', truckNo);
    if (totalWeight > 0) addField('Weight', `${formatAllocationWeight(totalWeight)} kg`);
    if (totalBags > 0) addField('Bags', totalBags);
    addField('Vehicle Type', payload.vehicleType);
    addField('Weighbridge Slip', payload.weighbridgeSlipNo);
    addField('Remarks', payload.remarks);
    addField('Note', payload.note);

    const headerParts = [typeLabel, truckNo, lotNos.join(', '), clientNames.join(', ')].filter(Boolean);
    const summaryParts = [
      warehouseNames.join(', '),
      commodityNames.join(', '),
      totalWeight > 0 ? `${formatAllocationWeight(totalWeight)} kg` : '',
      totalBags > 0 ? `${totalBags} bags` : '',
      dateValue,
    ].filter(Boolean);

    return {
      title: headerParts.join(' · '),
      summaryText: summaryParts.join(' · '),
      fields,
      allocations,
    };
  }

  function returnToOnlineErp() {
    if (!isOnline) {
      setNotice('Your connection was lost. You can continue working in the Offline Workspace.');
      return;
    }

    if (user && !error) {
      const pendingOfflineCount = visibleTransactions.filter(
        (transaction) => transaction.status !== 'SYNCED' && !transaction.serverSubmitted,
      ).length;
      if (pendingOfflineCount > 0 && !window.confirm(
        `There ${pendingOfflineCount === 1 ? 'is' : 'are'} ${pendingOfflineCount} pending offline draft${pendingOfflineCount === 1 ? '' : 's'} or unsynced transaction${pendingOfflineCount === 1 ? '' : 's'}. They will stay saved on this device and will not be synced or deleted. Continue to Online ERP?`,
      )) return;
    }

    router.push(user ? '/cold/dashboard' : '/');
  }
  const effectiveOutwardStock = useMemo(() => {
    const groups = outwardStock.map((group) => ({
      ...group,
      inwards: group.inwards.map((inward) => ({
        ...inward,
        availableAllocations: (inward.availableAllocations || []).map((allocation) => ({ ...allocation })),
      })),
    }));

    transactions.forEach((transaction) => {
      if (
        transaction.type !== 'COLD_OUTWARD' ||
        transaction.deleted ||
        transaction.status === 'SYNCED' ||
        transaction.transactionId === editingTransaction?.transactionId
      ) return;
      const items = Array.isArray(transaction.payload.items)
        ? transaction.payload.items.map(asRecord)
        : [];
      items.forEach((item) => {
        const inwardId = recordId(item.inwardId);
        const stackKey = `${item.chamberName || item.chamberNo}_${item.floorNo}_${item.stackNo}`;
        groups.forEach((group) => {
          const inward = group.inwards.find((entry) => entry._id === inwardId);
          if (!inward) return;
          const allocation = inward.availableAllocations.find((entry) =>
            `${entry.chamberName || entry.chamberNo}_${entry.floorNo}_${entry.stackNo}` === stackKey,
          );
          if (!allocation) return;
          allocation.availableQty = Math.max(
            0,
            Number(allocation.availableQty ?? allocation.allocatedWeight) - (Number(item.quantityKg) || 0),
          );
          allocation.bagsCount = Math.max(
            0,
            Number(allocation.bagsCount) - (Number(item.bagsCount) || 0),
          );
          inward.availableAllocations = inward.availableAllocations.filter(
            (entry) => Number(entry.availableQty ?? entry.allocatedWeight) > 0,
          );
          inward.availableQty = inward.availableAllocations.reduce(
            (total, entry) => total + Number(entry.availableQty ?? entry.allocatedWeight),
            0,
          );
        });
      });
    });

    return groups.map((group) => ({
      ...group,
      inwards: group.inwards.filter((inward) => Number(inward.availableQty) > 0),
    }));
  }, [editingTransaction?.transactionId, outwardStock, transactions]);

  const resumeTransaction = useCallback((transaction: OfflineTransaction) => {
    if (
      !user ||
      !canUseOfflinePermission(
        user,
        transaction.type === 'COLD_OUTWARD' ? 'outward' : 'inward',
        'edit',
      )
    ) {
      setNotice('Your cached permissions do not allow editing this draft.');
      return;
    }
    if (transaction.status === 'SYNCED' || transaction.status === 'SYNCING') return;
    if (transaction.serverSubmitted) {
      setNotice('This draft was submitted on another device. Its local changes were retained for review and cannot be resubmitted.');
      return;
    }
    if (transaction.submissionUncertain) {
      setNotice('This submission may already have reached the server. Retry it unchanged to confirm before editing.');
      return;
    }

    const payload = transaction.payload;
    if (transaction.type === 'COLD_OUTWARD') {
      const savedItems = Array.isArray(payload.items) ? payload.items.map(asRecord) : [];
      const cachedIds = new Set(
        outwardStock.flatMap((group) =>
          group.inwards.flatMap((inward) => [inward._id, inward.uniqueKey])
            .filter((id): id is string => typeof id === 'string' && id.length > 0),
        ),
      );
      if (savedItems.some((item) => !cachedIds.has(recordId(item.inwardId)))) {
        setNotice('This outward draft references stock that is not cached on this device. View or retry the saved draft, but do not edit it until stock data is downloaded again.');
        return;
      }
      setEditingTransaction(transaction);
      setMode('outward');
      setNotice('Resuming saved Outward draft.');
      return;
    }

    setEditingTransaction(transaction);
    setNotice('Resuming saved Inward draft.');

    if (transaction.type === 'COLD_INWARD') {
      const common = asRecord(payload.common);
      const savedClients = Array.isArray(payload.clients)
        ? payload.clients.map(asRecord)
        : [];
      const savedClient = savedClients[0] || {};
      const savedStacks = Array.isArray(savedClient.stacks)
        ? savedClient.stacks.map(asRecord)
        : [];
      const stackWeight = savedStacks.reduce(
        (total, stack) => total + (Number(stack.allocatedWeight) || 0),
        0,
      );
      const stackBags = savedStacks.reduce(
        (total, stack) => total + (Number(stack.allocatedBags) || 0),
        0,
      );
      const grossWeight = Number(common.grossWeight) || 0;
      const emptyWeight = Number(common.emptyWeight) || 0;

      setMode('inward');
      setInwardEntryMode(getInwardStackEntryMode(payload));
      setWarehouseId(recordId(payload.warehouseId) || recordId(common.warehouseId));
      setClientId(recordId(savedClient.clientId));
      setCommodityId(recordId(savedClient.commodityId) || recordId(common.commodityId));
      setLotNo(String(savedClient.lotNo || ''));
      setTruckNo(String(common.truckNo || ''));
      setInwardWeight(String(
        stackWeight ||
        Number(savedClient.quantityKg) ||
        (grossWeight > emptyWeight ? grossWeight - emptyWeight : 0) ||
        Number(savedClient.grossWeight) ||
        '',
      ));
      setInwardBags(String(
        savedStacks.length > 0
          ? stackBags
          : Number(savedClient.bagsCount) || '',
      ));
      setInwardStackAllocations(savedStacks.length > 0
        ? savedStacks.map((stack) => ({
          id: crypto.randomUUID(),
          chamberNo: String(stack.chamberNo ?? stack.chamberName ?? ''),
          floorNo: String(stack.floorNo ?? ''),
          stackNo: String(stack.stackNo ?? ''),
          stackQrText: String(stack.stackQrText ?? ''),
          allocatedWeight: String(stack.allocatedWeight ?? ''),
          allocatedBags: String(stack.allocatedBags ?? stack.bagsCount ?? ''),
          calculationBasis: 'bags',
        }))
        : [createEmptyStackAllocation()]);
      return;
    }
  }, [outwardStock, user]);

  useEffect(() => {
    if (loading || !user || editingTransaction || transactions.length === 0) return;
    const transactionId = new URLSearchParams(window.location.search).get('resume');
    if (!transactionId) return;
    const transaction = transactions.find((entry) => entry.transactionId === transactionId);
    if (!transaction) return;
    const timeoutId = window.setTimeout(() => {
      resumeTransaction(transaction);
      window.history.replaceState({}, '', '/offline');
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [editingTransaction, loading, resumeTransaction, transactions, user]);

  async function queueTransaction(
    type: OfflineTransaction['type'],
    payload: Record<string, unknown>,
  ): Promise<boolean> {
    if (!user || submittingRef.current) return false;
    if (editingTransaction && editingTransaction.type !== type) {
      setNotice('Stop editing the current transaction before saving a different transaction.');
      return false;
    }
    submittingRef.current = true;
    setSubmitting(true);
    try {
      if (editingTransaction) {
        await updateOfflineTransaction(editingTransaction.transactionId, {
          payload,
          deviceId: getOfflineDeviceId(),
          status: 'DRAFT',
          attempts: 0,
          nextAttemptAt: new Date().toISOString(),
          lastError: undefined,
          submissionUncertain: false,
          serverResult: undefined,
          draftSyncState: 'PENDING_SYNC',
          draftSyncError: undefined,
        });
        setEditingTransaction(undefined);
      } else {
        await enqueueOfflineTransaction({
          transactionId: crypto.randomUUID(),
          userId: user.userId,
          type,
          payload,
          deviceId: getOfflineDeviceId(),
          status: 'DRAFT',
        });
      }
      await refreshTransactions(user.userId);
      window.dispatchEvent(new Event('offline-transactions-updated'));
      window.dispatchEvent(new Event('offline-draft-sync-requested'));
      setNotice('Saved as a draft. It will be shared across your devices when online; final submission remains manual.');
      return true;
    } catch (queueError) {
      console.error('Unable to save the offline transaction:', queueError);
      setNotice('The transaction was not saved. Check device storage and try again.');
      return false;
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  const saveOutwardDraft = useCallback(async (
    payload: Record<string, unknown>,
    transactionId: string,
  ): Promise<boolean> => {
    const requiredAction = editingTransaction ? 'edit' : 'create';
    if (!user || !canUseOfflinePermission(user, 'outward', requiredAction) || submittingRef.current) {
      setNotice('Your cached permissions do not allow this outward draft to be saved.');
      return false;
    }
    if (editingTransaction && (
      editingTransaction.type !== 'COLD_OUTWARD' ||
      editingTransaction.transactionId !== transactionId
    )) {
      setNotice('Stop editing the current transaction before saving another outward draft.');
      return false;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      if (editingTransaction) {
        await updateOfflineTransaction(transactionId, {
          payload,
          deviceId: getOfflineDeviceId(),
          status: 'DRAFT',
          attempts: 0,
          nextAttemptAt: new Date().toISOString(),
          lastError: undefined,
          submissionUncertain: false,
          serverResult: undefined,
          draftSyncState: 'PENDING_SYNC',
          draftSyncError: undefined,
        });
        setEditingTransaction(undefined);
      } else {
        await enqueueOfflineTransaction({
          transactionId,
          userId: user.userId,
          type: 'COLD_OUTWARD',
          payload,
          deviceId: getOfflineDeviceId(),
          status: 'DRAFT',
        });
      }
      await refreshTransactions(user.userId);
      window.dispatchEvent(new Event('offline-transactions-updated'));
      window.dispatchEvent(new Event('offline-draft-sync-requested'));
      setNotice('Outward saved as a draft. It will be shared across your devices when online; final submission remains manual.');
      return true;
    } catch (saveError) {
      console.error('Unable to save the offline outward draft:', saveError);
      setNotice('The outward draft was not saved. Check device storage and try again.');
      return false;
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [editingTransaction, refreshTransactions, user]);

  const outwardFormInwards = effectiveOutwardStock.flatMap((group) => group.inwards);
  const outwardFormMode = {
    inwards: outwardFormInwards,
    draft: editingTransaction?.type === 'COLD_OUTWARD' ? editingTransaction : undefined,
    onSaveDraft: saveOutwardDraft,
    resetVersion: outwardFormResetVersion,
  };

  function updateInwardStack(
    index: number,
    updates: Partial<OfflineStackAllocationDraft>,
  ) {
    const average = getAverageWeightPerBag(inwardWeight, inwardBags);
    setInwardStackAllocations((current) =>
      current.map((allocation, allocationIndex) => {
        if (allocationIndex !== index) return allocation;
        const updated = { ...allocation, ...updates };
        if (updates.allocatedWeight !== undefined) {
          updated.calculationBasis = 'weight';
          updated.allocatedBags = average && updated.allocatedWeight !== ''
            ? formatAllocatedBags(Number(updated.allocatedWeight) / average)
            : '';
        } else if (updates.allocatedBags !== undefined) {
          updated.calculationBasis = 'bags';
          const bags = Number(updated.allocatedBags);
          updated.allocatedWeight = average &&
            updated.allocatedBags !== '' &&
            Number.isInteger(bags)
            ? formatAllocationWeight(bags * average)
            : '';
        }
        return updated;
      }),
    );
  }

  function updateInwardTotal(field: 'weight' | 'bags', value: string) {
    const nextWeight = field === 'weight' ? value : inwardWeight;
    const nextBags = field === 'bags' ? value : inwardBags;
    const average = getAverageWeightPerBag(nextWeight, nextBags);
    if (field === 'weight') setInwardWeight(value);
    else setInwardBags(value);
    setInwardStackAllocations((current) => current.map((allocation) => {
      if (allocation.calculationBasis === 'bags') {
        const bags = Number(allocation.allocatedBags);
        return {
          ...allocation,
          allocatedWeight: average &&
            allocation.allocatedBags !== '' &&
            Number.isInteger(bags)
            ? formatAllocationWeight(bags * average)
            : '',
        };
      }
      if (allocation.calculationBasis === 'weight') {
        const weight = Number(allocation.allocatedWeight);
        return {
          ...allocation,
          allocatedBags: average &&
            allocation.allocatedWeight !== '' &&
            Number.isFinite(weight)
            ? formatAllocatedBags(weight / average)
            : '',
        };
      }
      return allocation;
    }));
  }

  function addInwardStack() {
    setInwardStackAllocations((current) => [...current, createEmptyStackAllocation()]);
  }

  function removeInwardStack(index: number) {
    setInwardStackAllocations((current) =>
      current.filter((_, allocationIndex) => allocationIndex !== index),
    );
  }

  function handleInwardStackQrScan(scannedText: string) {
    if (scanningStackIndex === null) return;
    if (!selectedWarehouse) {
      setNotice('Please select a warehouse first.');
      return;
    }

    const result = resolveColdInwardStackQr(scannedText, selectedWarehouse);
    if (!result.success) {
      setNotice(result.error);
      return;
    }

    updateInwardStack(scanningStackIndex, {
      chamberNo: result.chamberNo,
      floorNo: result.floorNo,
      stackNo: result.stackNo,
      stackQrText: scannedText.trim(),
    });
    setNotice(`Scanned Stack QR: Chamber ${result.chamberLabel} · Floor ${result.floorLabel} · Stack ${result.stackLabel}`);
  }

  async function submitInward(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const requiredAction = editingTransaction ? 'edit' : 'create';
    if (!user || !canUseOfflinePermission(user, 'inward', requiredAction)) {
      setNotice('Your cached permissions do not allow inward transactions.');
      return;
    }
    const weight = Number(inwardWeight);
    const bags = Number(inwardBags);
    if (inwardBags !== '' && !Number.isInteger(bags)) {
      setNotice('Total bag count must be a whole number.');
      return;
    }
    if (!warehouseId || !clientId || !commodityId || !lotNo.trim() || !truckNo.trim() ||
      !(weight > 0) || !(bags > 0) || !Number.isInteger(bags)) {
      setNotice('Complete all required inward fields with positive weight and bag counts.');
      return;
    }
    const client = clients.find((item) => String(item._id) === clientId);
    const allowedCommodities = client?.commodityIds;
    if (Array.isArray(allowedCommodities) && allowedCommodities.length > 0 &&
      !allowedCommodities.map(String).includes(commodityId)) {
      setNotice('This commodity is not assigned to the selected client in the cached data.');
      return;
    }
    if (inwards.some((inward) => inward.lotNo?.toLowerCase() === lotNo.trim().toLowerCase()) ||
      transactions.some((transaction) => {
        const payload = transaction.payload as { clients?: Array<{ lotNo?: string }> };
        return transaction.type === 'COLD_INWARD' &&
          transaction.transactionId !== editingTransaction?.transactionId &&
          transaction.status !== 'SYNCED' &&
          payload.clients?.some((item) => item.lotNo?.toLowerCase() === lotNo.trim().toLowerCase());
      })) {
      setNotice('This lot number already exists locally. Choose a different lot number.');
      return;
    }

    const selectedClient = clients.find((item) => String(item._id) === clientId);
    if (!selectedClient || !selectedWarehouse) {
      setNotice('The selected client or warehouse is not present in the cached data.');
      return;
    }

    const stackLocations = new Set<string>();
    const stackAllocations: Array<Record<string, unknown>> = [];
    const previousPayload = editingTransaction?.type === 'COLD_INWARD'
      ? editingTransaction.payload
      : {};
    const previousClients = Array.isArray(previousPayload.clients)
      ? previousPayload.clients.map(asRecord)
      : [];
    const previousStacks = Array.isArray(previousClients[0]?.stacks)
      ? (previousClients[0].stacks as unknown[]).map(asRecord)
      : [];
    for (const [index, allocation] of inwardStackAllocations.entries()) {
      const chamber = selectedWarehouse.chambers?.find(
        (item) => String(item.chamberNo ?? item.name) === allocation.chamberNo ||
          item.name === allocation.chamberNo,
      );
      const floor = chamber?.floors?.find(
        (item) => String(item.floorNo ?? item.name) === allocation.floorNo ||
          item.name === allocation.floorNo,
      );
      const stack = floor?.stacks?.find(
        (item) => String(item.stackNo ?? item.name) === allocation.stackNo ||
          item.name === allocation.stackNo,
      );

      if (!chamber || !floor || !stack) {
        setNotice('Choose a cached chamber, floor, and stack for every allocation.');
        return;
      }

      const locationKey = [
        chamber.chamberNo ?? chamber.name,
        floor.floorNo ?? floor.name,
        stack.stackNo ?? stack.name,
      ].join(':');
      if (stackLocations.has(locationKey)) {
        setNotice('Choose a different rack for each stack allocation.');
        return;
      }
      stackLocations.add(locationKey);

      const allocatedWeight = inwardStackAllocations.length === 1
        ? weight
        : Number(allocation.allocatedWeight);
      const allocatedBags = inwardStackAllocations.length === 1
        ? bags
        : Number(allocation.allocatedBags);
      if (!Number.isInteger(allocatedBags)) {
        setNotice(`Allocated bag count for stack ${index + 1} must be a whole number. Adjust its weight or enter a whole bag count.`);
        return;
      }
      if (!(allocatedWeight > 0) || allocatedBags < 0) {
        setNotice('Each stack needs a positive weight and a whole-number bag allocation.');
        return;
      }

      stackAllocations.push({
        ...(previousStacks[index] || {}),
        chamberName: chamber.name || `Chamber ${chamber.chamberNo ?? ''}`.trim(),
        chamberNo: chamber.chamberNo ?? allocation.chamberNo,
        floorNo: floor.floorNo ?? allocation.floorNo,
        stackNo: stack.stackNo ?? allocation.stackNo,
        ...(allocation.stackQrText ? { stackQrText: allocation.stackQrText } : {}),
        allocatedWeight,
        allocatedBags,
      });
    }

    if (inwardStackAllocations.length > 1) {
      const allocatedWeight = stackAllocations.reduce(
        (total, allocation) => total + Number(allocation.allocatedWeight),
        0,
      );
      const allocatedBags = stackAllocations.reduce(
        (total, allocation) => total + Number(allocation.allocatedBags),
        0,
      );
      if (allocatedWeight > weight + 0.000001 || allocatedBags > bags) {
        setNotice('Total stack allocations cannot exceed the inward weight and bag totals.');
        return;
      }
      if (Math.abs(allocatedWeight - weight) > 0.01 || allocatedBags !== bags) {
        setNotice('Stack allocations must add up to the total inward weight and bags.');
        return;
      }
    }

    const previousCommon = asRecord(previousPayload.common);
    const previousClient = previousClients[0] || {};
    const clientPayload = {
      ...previousClient,
      clientId,
      commodityId,
      lotNo: lotNo.trim(),
      stockType: previousClient.stockType ||
        (selectedClient.clientType === 'PURCHASE' ? 'Purchase' : 'Self'),
      bagsCount: bags,
      stacks: stackAllocations,
    };
    const payload = {
      ...previousPayload,
      common: {
        ...previousCommon,
        date: previousCommon.date || new Date().toISOString().slice(0, 10),
        warehouseId,
        truckNo: truckNo.trim(),
        grossWeight: Number(previousCommon.grossWeight) > 0
          ? previousCommon.grossWeight
          : weight,
        emptyWeight: previousCommon.emptyWeight ?? 0,
        sameCommodity: previousCommon.sameCommodity ?? true,
        commodityId: previousCommon.commodityId || commodityId,
      },
      warehouseId,
      clients: [clientPayload, ...previousClients.slice(1)],
      stackEntryMode: inwardEntryMode,
    };
    const saved = await queueTransaction('COLD_INWARD', payload);
    if (saved) resetInwardForm();
  }

  async function submitTransactionDraft(transaction: OfflineTransaction) {
    const transactionId = transaction.transactionId;
    if (!user || submittingDraftId) return;
    const transactionModule = transaction.type === 'COLD_OUTWARD' ? 'outward' : 'inward';
    if (!canUseOfflinePermission(user, transactionModule, 'post')) {
      setNotice(`Your cached permissions do not allow posting ${transactionModule} transactions.`);
      return;
    }
    if (transaction.serverSubmitted) {
      setNotice('This draft was submitted on another device and cannot be submitted again.');
      return;
    }
    const transactionType = transaction.type === 'COLD_OUTWARD' ? 'outward' : 'inward';
    const confirmation = transactionType === 'outward'
      ? 'Submit this outward transaction now? The server will revalidate available stock.'
      : 'Submit this inward transaction now? This creates the final transaction.';
    if (!window.confirm(confirmation)) return;
    setSubmittingDraftId(transactionId);
    try {
      const result = await submitOfflineTransactionDraft(
        transactionId,
        user.userId,
        transaction.type,
      );
      setNotice(result.success
        ? `${transaction.type === 'COLD_INWARD' ? 'Inward' : 'Outward'} submitted successfully.`
        : result.error || 'Submission failed. The Draft is still saved on this device.');
      await refreshTransactions(user.userId);
    } catch (submitError) {
      console.error('Unable to submit the offline transaction draft:', submitError);
      setNotice('The Draft remains on this device, but its submission status could not be updated.');
    } finally {
      setSubmittingDraftId(undefined);
    }
  }

  async function deleteTransactionDraft(transaction: OfflineTransaction) {
    const transactionModule = transaction.type === 'COLD_OUTWARD' ? 'outward' : 'inward';
    if (!user || !canUseOfflinePermission(user, transactionModule, 'delete')) {
      setNotice(`Your cached permissions do not allow deleting ${transactionModule} drafts.`);
      return;
    }
    if (!window.confirm('Delete this draft from all devices?')) return;
    try {
      await removeOfflineDraft(transaction);
      await refreshTransactions(transaction.userId);
      setNotice('Draft deleted.');
    } catch (deleteError) {
      console.error('Unable to delete offline draft:', deleteError);
      setNotice('The draft could not be deleted. It remains available for retry.');
    }
  }

  async function retryDraftUpload(transaction: OfflineTransaction) {
    try {
      await retryOfflineDraftSync(transaction);
      setNotice('Retrying shared draft synchronization.');
    } catch (retryError) {
      console.error('Unable to retry shared draft synchronization:', retryError);
      setNotice('The draft could not be queued for synchronization.');
    }
  }

  async function syncDraftsWithConfirmation() {
    if (!user || syncingDrafts || uploadableDraftCount === 0 || !navigator.onLine) return;
    if (!window.confirm(
      `Sync ${uploadableDraftCount} saved Draft${uploadableDraftCount === 1 ? '' : 's'} to your account? They will remain Drafts and will not be posted.`,
    )) return;
    setSyncingDrafts(true);
    try {
      await syncOfflineDrafts(user.userId, { uploadPayloads: true });
      await refreshTransactions(user.userId);
      setNotice('Drafts synchronized to your account. They were not posted.');
    } catch (syncError) {
      console.error('Unable to synchronize confirmed Drafts:', syncError);
      setNotice(syncError instanceof Error ? syncError.message : 'Draft synchronization failed.');
    } finally {
      setSyncingDrafts(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-blue-700">Bharatgodam ERP</p>
            <h1 className="text-2xl font-bold">Cold storage offline workspace</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-3 py-1 text-sm font-semibold ${
              isOnline ? 'bg-green-100 text-green-900' : 'bg-amber-100 text-amber-900'
            }`}>
              {isOnline ? 'Online' : 'Offline'} · {pendingCount} pending
            </span>
            {isOnline && !loading && (
              <button
                type="button"
                onClick={returnToOnlineErp}
                className="rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
              >
                Back to Online ERP
              </button>
            )}
          </div>
        </header>

        {loading ? (
          <p role="status">Loading this device&apos;s offline workspace…</p>
        ) : error ? (
          <section className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-950">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => setWorkspaceLoadAttempt((attempt) => attempt + 1)}
              className="mt-3 rounded-md border border-amber-800 px-3 py-2 text-sm font-semibold text-amber-950 hover:bg-amber-100"
            >
              Try again
            </button>
          </section>
        ) : user ? (
          <>
            {(warehouses.length === 0 || clients.length === 0 || commodities.length === 0) && (
              <section role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-950">
                <p className="font-semibold">This device does not have the reference data needed for offline Inward and Outward.</p>
                <p className="mt-1 text-sm">
                  Reconnect to the internet, sign in, and download this device&apos;s offline data. Each device needs its own successful download.
                  Missing: {[
                    warehouses.length === 0 && 'warehouses',
                    clients.length === 0 && 'clients',
                    commodities.length === 0 && 'commodities',
                  ].filter(Boolean).join(', ')}.
                </p>
                <button
                  type="button"
                  disabled={!isOnline}
                  onClick={() => window.dispatchEvent(new Event('offline-data-refresh-requested'))}
                  className="mt-3 rounded-md border border-amber-800 px-3 py-2 text-sm font-semibold text-amber-950 enabled:hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isOnline ? 'Download offline data now' : 'Reconnect to download offline data'}
                </button>
              </section>
            )}
            {warehouses.length > 0 && clients.length > 0 && commodities.length > 0 && cachedOutwardItemCount === 0 && (
              <section role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-950">
                <p className="font-semibold">No outward stock is cached on this device.</p>
                <p className="mt-1 text-sm">
                  If stock should be available, reconnect and download offline data again. Outward requires stock to have been downloaded on this device.
                </p>
                <button
                  type="button"
                  disabled={!isOnline}
                  onClick={() => window.dispatchEvent(new Event('offline-data-refresh-requested'))}
                  className="mt-3 rounded-md border border-amber-800 px-3 py-2 text-sm font-semibold text-amber-950 enabled:hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isOnline ? 'Refresh offline data' : 'Reconnect to refresh offline data'}
                </button>
              </section>
            )}
            {!hasOfflinePermission && (
              <section role="alert" className="rounded-lg border border-rose-300 bg-rose-50 p-4 text-rose-950">
                This account has no Inward or Outward create permission saved for offline use. Sign in online and contact your administrator to check permissions.
              </section>
            )}
            <section className="rounded-lg border bg-white p-4 shadow-sm">
              <p className="font-medium">{user.fullName || user.email || 'Authorized user'}</p>
              <p className="mt-1 text-sm text-slate-600">
                Offline authorization is available until {new Date(getOfflineAuthorizationExpiry(user)).toLocaleString()}.
                Data reflects the last successful authorized download.
              </p>
            </section>

            <nav className="flex gap-2" aria-label="Offline transaction type">
              {canShowInwardForm && (
                <button type="button" disabled={editingTransaction?.type === 'COLD_OUTWARD'} onClick={() => setMode('inward')}
                  className={`rounded-md px-4 py-2 font-semibold ${activeMode === 'inward' ? 'bg-blue-700 text-white' : 'border bg-white'}`}>
                  Inward
                </button>
              )}
              {canShowOutwardForm && (
                <button type="button" disabled={editingTransaction?.type === 'COLD_INWARD'} onClick={() => setMode('outward')}
                  className={`rounded-md px-4 py-2 font-semibold ${activeMode === 'outward' ? 'bg-blue-700 text-white' : 'border bg-white'}`}>
                  Outward
                </button>
              )}
            </nav>

            {activeMode === 'inward' && canShowInwardForm && (
              <form onSubmit={submitInward} className="grid gap-3 rounded-lg border bg-white p-4 sm:grid-cols-2">
                <h2 className="font-semibold sm:col-span-2">
                  {editingTransaction?.type === 'COLD_INWARD' ? 'Resume inward draft' : 'New inward (saved locally)'}
                </h2>
                <select required value={warehouseId} onChange={(event) => {
                  setWarehouseId(event.target.value);
                  setInwardStackAllocations([createEmptyStackAllocation()]);
                }} className="rounded border p-2">
                  <option value="">Select warehouse</option>
                  {warehouses.map((warehouse) => <option key={warehouse._id} value={warehouse._id}>{warehouse.name}</option>)}
                </select>
                <select required value={clientId} onChange={(event) => setClientId(event.target.value)} className="rounded border p-2">
                  <option value="">Select client / farmer</option>
                  {clients.map((client) => <option key={String(client._id)} value={String(client._id)}>{String(client.name || client._id)}</option>)}
                </select>
                <select required value={commodityId} onChange={(event) => setCommodityId(event.target.value)} className="rounded border p-2">
                  <option value="">Select commodity</option>
                  {commodities.map((commodity) => (
                    <option key={String(commodity._id)} value={String(commodity._id)}>
                      {formatOfflineCommodityDisplay(commodity)}
                    </option>
                  ))}
                </select>
                <input required value={lotNo} onChange={(event) => setLotNo(event.target.value)} placeholder="Lot number" className="rounded border p-2" />
                <input required value={truckNo} onChange={(event) => setTruckNo(event.target.value)} placeholder="Truck number" className="rounded border p-2" />
                <input required type="number" min="0.01" step="0.01" value={inwardWeight} onChange={(event) => updateInwardTotal('weight', event.target.value)} placeholder="Net weight (kg)" className="rounded border p-2" />
                <input required type="number" min="1" step="1" value={inwardBags} onChange={(event) => updateInwardTotal('bags', event.target.value)} placeholder="Bags" className="rounded border p-2" />
                {averageWeightPerBag !== undefined && (
                  <p className="text-sm text-slate-600 sm:col-span-2">
                    Average weight per bag: {formatAllocationWeight(averageWeightPerBag)} kg
                  </p>
                )}
                {inwardBags !== '' && !Number.isInteger(Number(inwardBags)) && (
                  <p role="alert" className="text-sm font-medium text-rose-700 sm:col-span-2">
                    Total bag count must be a whole number.
                  </p>
                )}
                <section className="space-y-3 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-semibold">Stack allocations</h3>
                    <button type="button" onClick={addInwardStack} className="rounded border px-3 py-2 text-sm font-medium">
                      Add another stack
                    </button>
                  </div>
                  <div className="inline-flex rounded-md border bg-slate-50 p-1" role="group" aria-label="Stack entry mode">
                    <button
                      type="button"
                      aria-pressed={inwardEntryMode === 'SCAN_QR'}
                      onClick={() => setInwardEntryMode('SCAN_QR')}
                      className={`rounded px-3 py-1.5 text-sm font-medium ${inwardEntryMode === 'SCAN_QR' ? 'bg-blue-700 text-white' : 'text-slate-700 hover:bg-white'}`}
                    >
                      Scan Stack QR
                    </button>
                    <button
                      type="button"
                      aria-pressed={inwardEntryMode === 'MANUAL'}
                      onClick={() => setInwardEntryMode('MANUAL')}
                      className={`rounded px-3 py-1.5 text-sm font-medium ${inwardEntryMode === 'MANUAL' ? 'bg-blue-700 text-white' : 'text-slate-700 hover:bg-white'}`}
                    >
                      Manual Entry
                    </button>
                  </div>
                  {inwardStackAllocations.length > 1 && (
                    <p className="text-sm text-slate-600">
                      Enter each stack&apos;s share. Allocated weights and bags must add up to the inward totals above.
                    </p>
                  )}
                  {inwardStackAllocations.length > 1 && (
                    <div aria-live="polite" className="space-y-1 text-sm">
                      <p className="text-slate-700">
                        Allocated so far: {formatAllocatedBags(allocatedBagsTotal)} / {inwardBags || '0'} bags ·{' '}
                        {formatAllocationWeight(allocatedWeightTotal)} / {inwardWeight || '0'} kg
                      </p>
                      {fractionalAllocationIndex >= 0 && (
                        <p role="alert" className="font-medium text-rose-700">
                          Stack {fractionalAllocationIndex + 1} has a fractional bag count. Adjust its weight or enter a whole number of bags.
                        </p>
                      )}
                      {allocationsExceedTotals && (
                        <p role="alert" className="font-medium text-rose-700">
                          Total stack allocations cannot exceed the inward weight and bag totals.
                        </p>
                      )}
                    </div>
                  )}
                  {inwardStackAllocations.map((allocation, index) => {
                    const chamber = selectedWarehouse?.chambers?.find(
                      (item) => String(item.chamberNo ?? item.name) === allocation.chamberNo ||
                        item.name === allocation.chamberNo,
                    );
                    const floor = chamber?.floors?.find(
                      (item) => String(item.floorNo ?? item.name) === allocation.floorNo ||
                        item.name === allocation.floorNo,
                    );

                    return (
                      <fieldset key={allocation.id} className="grid gap-3 rounded border p-3 sm:grid-cols-2">
                        <legend className="px-1 text-sm font-medium">Stack {index + 1}</legend>
                        {inwardEntryMode === 'SCAN_QR' ? (
                          <div className="flex flex-col gap-2 sm:col-span-2">
                            <div className="grid gap-2 rounded border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950 sm:grid-cols-3">
                              <span>Chamber: {chamber?.name || (allocation.chamberNo ? `Chamber ${allocation.chamberNo}` : 'Not scanned')}</span>
                              <span>Floor: {floor?.name || (allocation.floorNo ? `Floor ${allocation.floorNo}` : 'Not scanned')}</span>
                              <span>Stack: {allocation.stackNo ? `Stack ${allocation.stackNo}` : 'Not scanned'}</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setScanningStackIndex(index);
                                setIsStackScannerOpen(true);
                              }}
                              className="justify-self-start rounded border border-blue-300 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50"
                            >
                              Scan QR
                            </button>
                          </div>
                        ) : (
                          <>
                            <select
                              required
                              aria-label={`Chamber for stack ${index + 1}`}
                              value={allocation.chamberNo}
                              onChange={(event) => updateInwardStack(index, {
                                chamberNo: event.target.value,
                                floorNo: '',
                                stackNo: '',
                              })}
                              className="rounded border p-2"
                            >
                              <option value="">Select chamber</option>
                              {selectedWarehouse?.chambers?.map((item, chamberIndex) => (
                                <option key={`${item.chamberNo}-${chamberIndex}`} value={String(item.chamberNo ?? item.name)}>
                                  {item.name || `Chamber ${item.chamberNo}`}
                                </option>
                              ))}
                            </select>
                            <select
                              required
                              aria-label={`Floor for stack ${index + 1}`}
                              value={allocation.floorNo}
                              onChange={(event) => updateInwardStack(index, {
                                floorNo: event.target.value,
                                stackNo: '',
                              })}
                              className="rounded border p-2"
                            >
                              <option value="">Select floor</option>
                              {chamber?.floors?.map((item, floorIndex) => (
                                <option key={`${item.floorNo}-${floorIndex}`} value={String(item.floorNo ?? item.name)}>
                                  {item.name || `Floor ${item.floorNo}`}
                                </option>
                              ))}
                            </select>
                            <select
                              required
                              aria-label={`Rack / stack ${index + 1}`}
                              value={allocation.stackNo}
                              onChange={(event) => updateInwardStack(index, { stackNo: event.target.value })}
                              className="rounded border p-2"
                            >
                              <option value="">Select rack / stack</option>
                              {floor?.stacks?.map((item, stackIndex) => (
                                <option key={`${item.stackNo}-${stackIndex}`} value={String(item.stackNo ?? item.name)}>
                                  {item.name || `Stack ${item.stackNo}`}
                                </option>
                              ))}
                            </select>
                          </>
                        )}
                        {inwardStackAllocations.length > 1 && (
                          <>
                            <input
                              required
                              type="number"
                              min="0.01"
                              step="0.000001"
                              aria-label={`Allocated weight for stack ${index + 1}`}
                              placeholder={`Stack ${index + 1} allocated weight (kg)`}
                              value={allocation.allocatedWeight}
                              onChange={(event) => updateInwardStack(index, { allocatedWeight: event.target.value })}
                              className="rounded border p-2"
                            />
                            <input
                              required
                              type="number"
                              min="0"
                              step="1"
                              aria-label={`Allocated bags for stack ${index + 1}`}
                              aria-invalid={allocation.allocatedBags !== '' &&
                                !Number.isInteger(Number(allocation.allocatedBags))}
                              placeholder={`Stack ${index + 1} allocated bags`}
                              value={allocation.allocatedBags}
                              onChange={(event) => updateInwardStack(index, { allocatedBags: event.target.value })}
                              className="rounded border p-2"
                            />
                          </>
                        )}
                        {inwardStackAllocations.length > 1 && (
                          <button
                            type="button"
                            onClick={() => removeInwardStack(index)}
                            className="justify-self-start rounded border border-rose-300 px-3 py-1.5 text-sm text-rose-700"
                          >
                            Remove stack
                          </button>
                        )}
                      </fieldset>
                    );
                  })}
                </section>
                <button disabled={submitting} className="rounded bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-60 sm:col-span-2">
                  {submitting
                    ? 'Saving…'
                    : editingTransaction?.type === 'COLD_INWARD' ? 'Save Draft Changes' : 'Save inward offline'}
                </button>
              </form>
            )}

            {activeMode === 'outward' && canShowOutwardForm && (
              outwardFormInwards.length > 0 ? (
                <ColdOutwardForm
                  key={editingTransaction?.type === 'COLD_OUTWARD'
                    ? editingTransaction.transactionId
                    : `new-outward-${outwardFormResetVersion}`}
                  clients={clients}
                  commodities={commodities}
                  warehouses={warehouses}
                  onSuccess={() => setOutwardFormResetVersion((version) => version + 1)}
                  offlineMode={outwardFormMode}
                  canAdd={canUseOfflinePermission(user, 'outward', 'create')}
                  canEdit={canUseOfflinePermission(user, 'outward', 'edit')}
                  canPost={canUseOfflinePermission(user, 'outward', 'post')}
                />
              ) : (
                <p className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
                  No available outward stock is cached on this device. Open the ERP online, wait for the authorized stock download to finish, then reopen Offline Outward.
                </p>
              )
            )}

            {notice && <p role="status" className="rounded border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950">{notice}</p>}

            <section className="rounded-lg border bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">Saved transactions: {visibleTransactions.length} · {pendingCount} pending sync</h2>
                {uploadableDraftCount > 0 && (
                  <button
                    type="button"
                    disabled={syncingDrafts || !navigator.onLine}
                    onClick={() => void syncDraftsWithConfirmation()}
                    className="rounded border border-blue-300 px-3 py-1.5 font-semibold text-blue-800 disabled:opacity-60"
                  >
                    {syncingDrafts ? 'Syncing Drafts…' : `Sync drafts (${uploadableDraftCount})`}
                  </button>
                )}
              </div>
              {visibleTransactions.length === 0 ? (
                <p className="mt-2 text-sm text-slate-600">No saved transactions are available.</p>
              ) : (
                <ul className="mt-3 divide-y">
                  {visibleTransactions.map((transaction) => {
                    const display = formatSavedTransactionDisplay(transaction);
                    return (
                    <li key={transaction.transactionId} className="py-3 text-sm">
                      <div className="flex flex-wrap justify-between gap-2">
                        <span className="font-medium">{display.title}</span>
                        <span>{transaction.serverSubmitted
                          ? 'Submitted on another device'
                          : transaction.status === 'SYNCED'
                          ? 'Synced'
                          : transaction.serverStatus === 'CONFLICT'
                            ? 'Conflict'
                          : transaction.status === 'FAILED' || transaction.lastError
                            || transaction.draftSyncState === 'FAILED'
                            ? 'Sync Failed'
                            : transaction.draftSyncState === 'SYNCED'
                              ? 'Synced'
                            : transaction.status === 'PENDING_SYNC' || transaction.status === 'SYNCING'
                              || transaction.draftSyncState === 'PENDING_SYNC'
                              || transaction.draftSyncState === 'SYNCING'
                              ? 'Pending Sync'
                              : 'Draft'}
                        </span>
                      </div>
                      {display.summaryText && (
                        <p className="mt-1 text-slate-700">{display.summaryText}</p>
                      )}
                      <p className="mt-1 text-slate-600">{new Date(transaction.createdAt).toLocaleString()}</p>
                      {transaction.lastError && <p className="mt-1 text-rose-700">{transaction.lastError}</p>}
                      {transaction.draftSyncError && <p className="mt-1 text-rose-700">{transaction.draftSyncError}</p>}
                      {transaction.remotePendingOnly && (
                        <p className="mt-2 rounded bg-amber-50 p-3 text-amber-950">
                          The transaction payload is still on another device. Confirm Draft Sync there to make it available here.
                        </p>
                      )}
                      {!transaction.remotePendingOnly && <details className="mt-2 rounded border bg-slate-50 p-3">
                        <summary className="cursor-pointer font-semibold text-blue-800">View Transaction</summary>
                        <div className="mt-2 space-y-2 rounded bg-white p-3 text-xs text-slate-800">
                          {display.fields.length > 0 && (
                            <dl className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
                              {display.fields.map((field) => (
                                <div key={field.label} className="flex gap-1.5">
                                  <dt className="font-semibold text-slate-600">{field.label}:</dt>
                                  <dd className="break-words">{field.value}</dd>
                                </div>
                              ))}
                            </dl>
                          )}
                          {display.allocations.length > 0 && (
                            <div>
                              <p className="font-semibold text-slate-600">Stack Details:</p>
                              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                                {display.allocations.map((allocation, allocationIndex) => (
                                  <li key={allocationIndex}>{allocation}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {display.fields.length === 0 && display.allocations.length === 0 && (
                            <p className="text-slate-600">No additional transaction details recorded.</p>
                          )}
                        </div>
                      </details>}
                      {transaction.submissionUncertain && !transaction.serverSubmitted && (
                        <p className="mt-1 text-amber-800">
                          Retry this unchanged draft to confirm whether the server saved it before editing.
                        </p>
                      )}
                      {transaction.status !== 'SYNCED' && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {canUseOfflinePermission(
                            user,
                            transaction.type === 'COLD_OUTWARD' ? 'outward' : 'inward',
                            'edit',
                          ) && (
                            <button
                              type="button"
                              disabled={
                                Boolean(editingTransaction) ||
                                transaction.serverSubmitted === true ||
                                transaction.remotePendingOnly === true ||
                                transaction.submissionUncertain === true ||
                                transaction.status === 'SYNCING' ||
                                submittingDraftId === transaction.transactionId
                              }
                              onClick={() => resumeTransaction(transaction)}
                              className="rounded border px-3 py-1.5 font-semibold disabled:opacity-60"
                            >
                              Resume Transaction
                            </button>
                          )}
                          {canUseOfflinePermission(
                            user,
                            transaction.type === 'COLD_OUTWARD' ? 'outward' : 'inward',
                            'post',
                          ) && (
                            <button
                              type="button"
                              disabled={
                                transaction.serverSubmitted === true ||
                                transaction.remotePendingOnly === true ||
                                submittingDraftId === transaction.transactionId ||
                                editingTransaction?.transactionId === transaction.transactionId
                              }
                              onClick={() => void submitTransactionDraft(transaction)}
                              className="rounded border border-blue-300 px-3 py-1.5 font-semibold text-blue-800 disabled:opacity-60"
                            >
                              {transaction.serverSubmitted
                                ? 'Submitted elsewhere'
                                : submittingDraftId === transaction.transactionId ? 'Submitting…' : 'Submit Transaction'}
                            </button>
                          )}
                          {transaction.draftSyncState === 'FAILED' &&
                            !transaction.serverSubmitted &&
                            !transaction.remotePendingOnly && (
                            <button
                              type="button"
                              disabled={
                                (typeof navigator !== 'undefined' && !navigator.onLine) ||
                                submittingDraftId === transaction.transactionId
                              }
                              onClick={() => void retryDraftUpload(transaction)}
                              className="rounded border border-amber-300 px-3 py-1.5 font-semibold text-amber-900 disabled:opacity-60"
                            >
                              Retry Draft Sync
                            </button>
                          )}
                          {canUseOfflinePermission(
                            user,
                            transaction.type === 'COLD_OUTWARD' ? 'outward' : 'inward',
                            'delete',
                          ) && (
                            <button
                              type="button"
                              disabled={submittingDraftId === transaction.transactionId}
                              onClick={() => void deleteTransactionDraft(transaction)}
                              className="rounded border border-rose-300 px-3 py-1.5 font-semibold text-rose-700 disabled:opacity-60"
                            >
                              Delete Draft
                            </button>
                          )}
                        </div>
                      )}
                    </li>
                    );
                  })}
                </ul>
              )}
            </section>
            <section className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950">
              Draft status and source-device metadata are shared with your account. Draft details are uploaded only after you confirm synchronization; posting always requires a separate action.
            </section>
          </>
        ) : null}
      </div>
      <StackQRScannerModal
        isOpen={isStackScannerOpen}
        onClose={() => setIsStackScannerOpen(false)}
        onScanSuccess={handleInwardStackQrScan}
      />
    </main>
  );
}
