'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import ColdInwardList from './cold-inward-list';
import ColdInwardForm from './cold-inward-form';
import { Button } from '@/components/ui/button';
import { Plus, X, FileEdit, Trash2 } from 'lucide-react';
import { getColdInwards, getColdInwardDrafts, deleteColdInwardDraft } from '@/app/actions/cold-inward-actions';
import { Toaster, toast } from 'react-hot-toast';
import { useColdTranslation } from '@/components/providers/cold-language-provider';
import { useSession } from 'next-auth/react';
import { hasPermission } from '@/lib/permissions';
import type { OfflineTransaction } from '@/lib/offline-db';
import { submitOfflineColdInwardDraft } from '@/lib/offline-inward-sync';
import { removeOfflineDraft, syncOfflineDrafts } from '@/lib/offline-draft-sync';
import { useDraftSync } from './use-draft-sync';
import { retryConflictResolution } from '@/lib/offline-conflict-sync';
import type { SharedOfflineDraft } from '@/lib/offline-db';
import {
  fetchSharedOfflineDraft,
  postSharedOfflineDraft,
  updateSharedOfflineDraft,
} from '@/lib/shared-offline-draft-client';

interface ColdInwardWrapperProps {
  initialInwards: any[];
  pagination?: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
  initialDrafts?: any[];
  clients: any[];
  commodities: any[];
  warehouses: any[];
  searchParams?: { [key: string]: string | undefined };
  permissions?: {
    add: boolean;
    edit: boolean;
    delete: boolean;
    post: boolean;
    resolve?: boolean;
  };
}

function getOfflineDraftWarehouseId(draft: OfflineTransaction): string {
  const payload = draft.payload as Record<string, unknown>;
  const common = payload.common && typeof payload.common === 'object'
    ? payload.common as Record<string, unknown>
    : {};
  return String(draft.warehouseId || common.warehouseId || payload.warehouseId || '');
}

export default function ColdInwardWrapper({ initialInwards, pagination: initialPagination, initialDrafts = [], clients, commodities, warehouses, searchParams, permissions }: ColdInwardWrapperProps) {
  const router = useRouter();
  const { t } = useColdTranslation();
  const { data: session } = useSession();
  const canAdd = permissions?.add ?? hasPermission(session ?? null, 'inward', 'create');
  const canEdit = permissions?.edit ?? hasPermission(session ?? null, 'inward', 'edit');
  const canDelete = permissions?.delete ?? hasPermission(session ?? null, 'inward', 'delete');
  const canPost = permissions?.post ?? hasPermission(session ?? null, 'inward', 'post');
  const canResolve = session
    ? hasPermission(session, 'inward', 'resolve')
    : (permissions?.resolve ?? false);
  const [inwards, setInwards] = useState(initialInwards);
  const [pagination, setPagination] = useState(initialPagination);
  const [isLoadingPage, setIsLoadingPage] = useState(false);
  const [drafts, setDrafts] = useState(initialDrafts);
  const [submittingOfflineDraftId, setSubmittingOfflineDraftId] = useState<string>();
  const [backOnlineBanner, setBackOnlineBanner] = useState(false);
  const [isAdding, setIsAdding] = useState(
    (searchParams?.action === 'add' && canAdd) || Boolean(searchParams?.resume && (canEdit || canPost)),
  );
  const [editingDraft, setEditingDraft] = useState<any>(null);
  const [sharedDraft, setSharedDraft] = useState<SharedOfflineDraft | null>(null);
  const [isLoadingSharedDraft, setIsLoadingSharedDraft] = useState(
    Boolean(searchParams?.resume) && (canEdit || canPost),
  );
  const userId = session?.user?.id;
  const resumeId = searchParams?.resume;
  const {
    transactions: offlineDrafts,
    conflicts,
    resolutions,
    online,
    isSyncing,
    sharedCounts,
    retry: retryOfflineSync,
    syncNow,
  } = useDraftSync(userId, searchParams?.warehouseId);
  const selectedWarehouseId = searchParams?.warehouseId;
  const visibleOfflineDrafts = offlineDrafts.filter((draft) =>
    draft.userId === userId &&
    !draft.deleted &&
    !draft.serverSubmitted &&
    (!selectedWarehouseId || getOfflineDraftWarehouseId(draft) === selectedWarehouseId),
  );
  const localPendingSyncCount = new Set(visibleOfflineDrafts.filter((draft) =>
    draft.status === 'DRAFT' && draft.draftSyncState !== 'SYNCED',
  ).map((draft) => draft.transactionId)).size;
  const pendingSyncCount = online && sharedCounts
    ? sharedCounts.pending
    : localPendingSyncCount;
  const uploadableDraftCount = new Set(offlineDrafts.filter((draft) =>
    draft.userId === userId &&
    draft.status === 'DRAFT' &&
    !draft.serverSubmitted &&
    !draft.remotePendingOnly &&
    draft.draftSyncState !== 'SYNCED',
  ).map((draft) => draft.transactionId)).size;
  const pendingResolutionCount = resolutions.filter((resolution) =>
    resolution.status !== 'FAILED',
  ).length;
  const failedResolution = resolutions.find((resolution) => resolution.status === 'FAILED');
  const previousOnline = useRef(online);

  useEffect(() => {
    if (!resumeId) return;
    if (!canEdit && !canPost) {
      toast.error('You do not have permission to edit or post inward drafts.');
      router.replace('/cold/inward');
      return;
    }
    let active = true;
    void fetchSharedOfflineDraft(resumeId, 'COLD_INWARD')
      .then((draft) => {
        if (active) setSharedDraft(draft);
      })
      .catch((error) => {
        if (!active) return;
        toast.error(error instanceof Error ? error.message : 'Unable to open this Draft.');
        setIsAdding(false);
        router.replace('/cold/inward');
      })
      .finally(() => {
        if (active) setIsLoadingSharedDraft(false);
      });
    return () => {
      active = false;
    };
  }, [canEdit, canPost, resumeId, router]);

  useEffect(() => {
    if (!previousOnline.current && online) setBackOnlineBanner(true);
    previousOnline.current = online;
  }, [online]);

  useEffect(() => {
    if (!backOnlineBanner || !online || pendingSyncCount > 0) return;
    const timeoutId = window.setTimeout(() => setBackOnlineBanner(false), 5000);
    return () => window.clearTimeout(timeoutId);
  }, [backOnlineBanner, online, pendingSyncCount]);

  // Convert searchParams to proper prefillData format for the form if coming from Stack Details
  const initialPrefill = searchParams?.warehouseId ? {
    common: {
      warehouseId: searchParams.warehouseId,
    },
    clients: [{
      id: Date.now().toString(),
      clientId: '',
      commodityId: '',
      gradingApplied: false,
      gradingRate: 0,
      gradingChargeType: 'Per Bag',
      stockType: 'Self',
      stacks: [{
        id: Date.now().toString(),
        chamberNo: searchParams.chamberName,
        floorNo: searchParams.floorNo,
        stackNo: searchParams.stackNo,
        stockType: 'Self'
      }]
    }]
  } : searchParams;

  const refreshData = async () => {
    try {
      const [data, draftsData] = await Promise.all([
        getColdInwards({
          page: pagination?.page || 1,
          limit: pagination?.limit || 50,
          warehouseId: searchParams?.warehouseId,
          clientId: searchParams?.clientId,
          commodityId: searchParams?.commodityId,
          search: searchParams?.search,
        }),
        getColdInwardDrafts()
      ]);
      setInwards(data.inwards);
      setPagination(data.pagination);
      setDrafts(draftsData);
    } catch (err: any) {
      toast.error(err.message || t('inward.refreshFailed'));
    }
    setIsAdding(false);
    setEditingDraft(null);
    if (resumeId) {
      setSharedDraft(null);
      router.replace('/cold/inward');
    }
  };

  useEffect(() => {
    if (!online) return;
    let active = true;
    let refreshRunning = false;
    const refreshPostedSnapshot = async () => {
      if (!active || !navigator.onLine || refreshRunning) return;
      refreshRunning = true;
      try {
        const result = await getColdInwards({
          page: pagination?.page || 1,
          limit: pagination?.limit || 50,
          warehouseId: searchParams?.warehouseId,
          clientId: searchParams?.clientId,
          commodityId: searchParams?.commodityId,
          search: searchParams?.search,
        });
        if (active) {
          setInwards(result.inwards);
          setPagination(result.pagination);
        }
      } catch (error) {
        if (!(error instanceof TypeError)) {
          console.error('Unable to refresh posted inward transactions:', error);
        }
      } finally {
        refreshRunning = false;
      }
    };
    const refreshOnFocus = () => void refreshPostedSnapshot();
    const refreshOnSync = () => void refreshPostedSnapshot();
    void refreshPostedSnapshot();
    const intervalId = window.setInterval(() => void refreshPostedSnapshot(), 20_000);
    window.addEventListener('focus', refreshOnFocus);
    window.addEventListener('online', refreshOnSync);
    window.addEventListener('offline-transactions-updated', refreshOnSync);
    return () => {
      active = false;
      window.clearInterval(intervalId);
      window.removeEventListener('focus', refreshOnFocus);
      window.removeEventListener('online', refreshOnSync);
      window.removeEventListener('offline-transactions-updated', refreshOnSync);
    };
  }, [
    online,
    pagination?.page,
    pagination?.limit,
    searchParams?.warehouseId,
    searchParams?.clientId,
    searchParams?.commodityId,
    searchParams?.search,
  ]);

  const handlePageChange = async (newPage: number) => {
    setIsLoadingPage(true);
    try {
      const result = await getColdInwards({
        page: newPage,
        limit: pagination?.limit || 50,
        warehouseId: searchParams?.warehouseId,
        clientId: searchParams?.clientId,
        commodityId: searchParams?.commodityId,
        search: searchParams?.search,
      });
      setInwards(result.inwards);
      setPagination(result.pagination);
    } catch (err: any) {
      toast.error(err.message || 'Failed to change page');
    } finally {
      setIsLoadingPage(false);
    }
  };

  const handleLimitChange = async (newLimit: number) => {
    setIsLoadingPage(true);
    try {
      const result = await getColdInwards({
        page: 1,
        limit: newLimit,
        warehouseId: searchParams?.warehouseId,
        clientId: searchParams?.clientId,
        commodityId: searchParams?.commodityId,
        search: searchParams?.search,
      });
      setInwards(result.inwards);
      setPagination(result.pagination);
    } catch (err: any) {
      toast.error(err.message || 'Failed to change page size');
    } finally {
      setIsLoadingPage(false);
    }
  };

  const handleResumeDraft = (draft: any) => {
    if (!canEdit && !canPost) {
      toast.error('You do not have permission to open this draft.');
      return;
    }
    setEditingDraft(draft);
    setIsAdding(true);
  };

  const handleDeleteDraft = async (draftId: string) => {
    if (!canDelete) {
      toast.error('You do not have permission to delete inward drafts.');
      return;
    }
    if (!confirm('Are you sure you want to delete this draft?')) return;
    try {
      const res = await deleteColdInwardDraft(draftId);
      if (res.success) {
        toast.success('Draft deleted');
        refreshData();
      } else {
        toast.error(res.error || 'Failed to delete draft');
      }
    } catch (err) {
      toast.error('Something went wrong');
    }
  };

  const handleSubmitOfflineDraft = async (transactionId: string) => {
    if (!canPost) {
      toast.error('You do not have permission to post inward transactions.');
      return;
    }
    if (!userId || submittingOfflineDraftId) return;
    const draft = offlineDrafts.find((entry) => entry.transactionId === transactionId);
    if (draft?.remotePendingOnly) {
      toast.error('The Draft payload is still on its source device. Confirm Draft Sync there first.');
      return;
    }
    if (draft?.serverStatus === 'CONFLICT') {
      toast.error('Resolve the Lot No. conflict before posting this Draft.');
      return;
    }
    if (!online) {
      toast.error('Reconnect before posting this Draft.');
      return;
    }
    if (draft?.serverSubmitted) {
      toast.error('This draft was submitted on another device and cannot be submitted again.');
      return;
    }
    setSubmittingOfflineDraftId(transactionId);
    try {
      const result = await submitOfflineColdInwardDraft(transactionId, userId);
      if (!result.success) {
        toast.error(result.error || 'Inward submission failed. The Draft remains on this device.');
        return;
      }

      toast.success('Inward submitted successfully.');
      await Promise.all([refreshData(), syncNow()]);
    } catch (error) {
      console.error('Unable to submit the local cold-storage inward draft:', error);
      toast.error('The Draft remains on this device, but could not be submitted.');
    } finally {
      setSubmittingOfflineDraftId(undefined);
    }
  };

  const handleResumeOfflineDraft = (draft: OfflineTransaction) => {
    if (!canEdit && !canPost) {
      toast.error('You do not have permission to edit or post inward drafts.');
      return;
    }
    const route = draft.type === 'COLD_OUTWARD' ? '/cold/outward' : '/cold/inward';
    window.location.assign(`${route}?resume=${encodeURIComponent(draft.transactionId)}`);
  };

  const handleDiscardOfflineDraft = async (draft: OfflineTransaction) => {
    if (!canDelete) {
      toast.error('You do not have permission to delete inward drafts.');
      return;
    }
    if (!confirm(`Discard the Draft for Lot No. ${(draft.payload as any).clients?.[0]?.lotNo || ''}?`)) return;
    try {
      await removeOfflineDraft(draft);
      toast.success('Draft discarded.');
      await syncNow();
    } catch (error) {
      console.error('Unable to discard the inward Draft:', error);
      toast.error(error instanceof Error ? error.message : 'Unable to discard this Draft.');
    }
  };

  const handleRetryOfflineDraft = async (draft: OfflineTransaction) => {
    try {
      await retryOfflineSync(draft);
      toast.success('Draft queued for retry.');
    } catch (error) {
      console.error('Unable to retry the inward Draft:', error);
      toast.error(error instanceof Error ? error.message : 'Unable to retry this Draft.');
    }
  };

  const handleSyncDrafts = async () => {
    if (!userId || !online || uploadableDraftCount === 0 || isSyncing) return;
    if (!window.confirm(
      `Sync ${uploadableDraftCount} saved Draft${uploadableDraftCount === 1 ? '' : 's'} to your account? They will remain Drafts and will not be posted.`,
    )) return;
    try {
      await syncOfflineDrafts(userId, { uploadPayloads: true });
      await syncNow();
      toast.success('Drafts synchronized to your account.');
    } catch (error) {
      console.error('Unable to synchronize confirmed inward Drafts:', error);
      toast.error(error instanceof Error ? error.message : 'Draft synchronization failed.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 mb-6">
        <h1 className="text-3xl font-bold tracking-tight">{t('inward.pageTitle')}</h1>
        <p className="text-slate-500">
          {t('inward.pageDescription')}
        </p>
      </div>
      <Toaster />
      {conflicts.length > 0 ? (
        <div role="status" aria-live="polite" className="w-full border-l-4 border-orange-800 bg-orange-100 px-4 py-2 text-sm font-semibold text-orange-950">
          {conflicts.length} drafts share Lot No. {conflicts[0].lotNo}. Resolve the conflict before posting.
        </div>
      ) : !online ? (
        <div role="status" aria-live="polite" className="w-full border-l-4 border-orange-800 bg-orange-100 px-4 py-2 text-sm font-semibold text-orange-950">
          You are offline. {visibleOfflineDrafts.length} drafts are saved on this device and will sync when you reconnect.
        </div>
      ) : backOnlineBanner && pendingSyncCount === 0 ? (
        <div role="status" aria-live="polite" className="w-full border-l-4 border-emerald-800 bg-emerald-100 px-4 py-2 text-sm font-semibold text-emerald-950">
          Back online. All changes are synced.
        </div>
      ) : null}
      {failedResolution && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border-l-4 border-red-800 bg-red-100 px-4 py-2 text-sm font-semibold text-red-950">
          <span>Conflict resolution needs attention: {failedResolution.lastError || 'The server rejected the saved choice.'}</span>
          <Button size="sm" variant="outline" onClick={() => void retryConflictResolution(failedResolution)}>
            Retry resolution
          </Button>
        </div>
      )}
      <div className="flex justify-between items-center border-b pb-2">
        <h2 className="text-xl font-semibold">{t('inward.pageTitle')}</h2>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <div
            role="status"
            aria-live="polite"
            className={`inline-flex items-center gap-2 rounded-md px-3 py-2 text-xs font-semibold ${
              !online
                ? 'bg-orange-800 text-white'
                : isSyncing
                  ? 'bg-blue-800 text-white'
                  : pendingSyncCount > 0
                    ? 'bg-orange-800 text-white'
                    : 'bg-emerald-800 text-white'
            }`}
          >
            {isSyncing && <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />}
            {!online
              ? `Offline · ${pendingSyncCount} pending`
              : isSyncing
                ? `Syncing ${pendingSyncCount} drafts…`
                : pendingSyncCount > 0
                  ? `Online · ${pendingSyncCount} pending`
                  : 'Online · All synced'}
            {pendingResolutionCount > 0 && <span>· {pendingResolutionCount} resolution queued</span>}
          </div>
          {uploadableDraftCount > 0 && (
            <Button
              variant="outline"
              disabled={!online || isSyncing}
              onClick={() => void handleSyncDrafts()}
            >
              {isSyncing ? 'Syncing…' : `Sync drafts (${uploadableDraftCount})`}
            </Button>
          )}
          {(isAdding || canAdd) && (
            <Button
              onClick={() => {
                if (isAdding) {
                  setIsAdding(false);
                  setEditingDraft(null);
                  setSharedDraft(null);
                  if (resumeId) router.replace('/cold/inward');
                } else if (canAdd) {
                  setIsAdding(true);
                }
              }}
              variant={isAdding ? "outline" : "default"}
            >
              {isAdding ? <><X className="mr-2 h-4 w-4" /> {t('common.cancel')}</> : <><Plus className="mr-2 h-4 w-4" /> {t('inward.addInward')}</>}
            </Button>
          )}
        </div>
      </div>

      {isAdding && (
        <div className="mb-6">
          {isLoadingSharedDraft ? (
            <p role="status" className="rounded border bg-slate-50 p-4 text-sm text-slate-600">Loading synchronized Draft…</p>
          ) : (
            <ColdInwardForm
              key={sharedDraft?.transactionId || editingDraft?._id || 'new-inward'}
              clients={clients}
              commodities={commodities}
              warehouses={warehouses}
              onSuccess={refreshData}
              prefillData={sharedDraft?.payload || (editingDraft ? editingDraft.formData : initialPrefill)}
              draftId={editingDraft ? editingDraft._id : undefined}
              sharedDraft={sharedDraft || undefined}
              onSaveSharedDraft={async (payload) => {
                if (!sharedDraft || !userId) throw new Error('Draft editing is unavailable for this account.');
                setSharedDraft(await updateSharedOfflineDraft(userId, sharedDraft, payload));
              }}
              onPostSharedDraft={async (payload) => {
                if (!sharedDraft || !userId) throw new Error('Draft submission is unavailable for this account.');
                await postSharedOfflineDraft(userId, sharedDraft, payload, setSharedDraft);
              }}
              canAdd={canAdd}
              canEdit={canEdit}
              canPost={canPost}
            />
          )}
        </div>
      )}

      {!isAdding && drafts.length > 0 && (
        <div className="mb-6 space-y-4">
          <h3 className="font-semibold text-lg text-slate-700 border-b pb-2">Saved Drafts</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {drafts.map((draft: any) => (
              <div key={draft._id} className="p-4 border rounded-lg bg-orange-50 flex flex-col gap-2 relative">
                <div className="flex justify-between">
                  <span className="text-xs font-semibold bg-orange-200 text-orange-800 px-2 py-1 rounded">Draft</span>
                  <span className="text-xs text-slate-500">{new Date(draft.updatedAt).toLocaleDateString()}</span>
                </div>
                <p className="font-medium text-sm">
                  {draft.formData?.clients?.length || 0} Client(s)
                </p>
                <p className="text-xs text-slate-600 truncate">
                  Truck: {draft.formData?.common?.truckNo || 'N/A'}
                </p>
                <div className="flex gap-2 mt-2">
                  {(canEdit || canPost) && (
                    <Button size="sm" variant="outline" className="flex-1" onClick={() => handleResumeDraft(draft)}>
                      <FileEdit className="w-4 h-4 mr-1" /> Resume
                    </Button>
                  )}
                  {canDelete && (
                    <Button size="sm" variant="destructive" onClick={() => handleDeleteDraft(draft._id)}>
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <ColdInwardList 
        inwards={inwards} 
        pagination={pagination}
        onPageChange={handlePageChange}
        onLimitChange={handleLimitChange}
        isLoading={isLoadingPage}
        fetchFullDataset={async () => {
          const result = await getColdInwards({
            limit: -1,
            warehouseId: searchParams?.warehouseId,
            clientId: searchParams?.clientId,
            commodityId: searchParams?.commodityId,
            search: searchParams?.search,
          });
          return result.inwards;
        }}
        draftTransactions={visibleOfflineDrafts}
        syncCounts={sharedCounts}
        conflictGroups={conflicts}
        clients={clients}
        commodities={commodities}
        warehouses={warehouses}
        online={online}
        userId={userId}
        onEditDraft={handleResumeOfflineDraft}
        onPostDraft={(draft) => void handleSubmitOfflineDraft(draft.transactionId)}
        onDiscardDraft={(draft) => void handleDiscardOfflineDraft(draft)}
        onRetryDraft={(draft) => void handleRetryOfflineDraft(draft)}
        onDraftsChanged={() => void syncNow()}
        canEdit={canEdit}
        canDelete={canDelete}
        canPost={canPost}
        canResolve={canResolve}
      />
    </div>
  );
}
