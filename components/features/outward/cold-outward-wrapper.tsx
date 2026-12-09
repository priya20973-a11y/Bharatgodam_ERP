'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import ColdOutwardList from './cold-outward-list';
import ColdOutwardForm from './cold-outward-form';
import { Button } from '@/components/ui/button';
import { Plus, X } from 'lucide-react';
import { getColdOutwards } from '@/app/actions/cold-outward-actions';
import { Toaster, toast } from 'react-hot-toast';
import { useColdTranslation } from '@/components/providers/cold-language-provider';
import { hasPermission } from '@/lib/permissions';
import {
  getOfflineTransactions,
  mergeSharedOfflineDrafts,
  type OfflineDraftSyncCounts,
  type OfflineTransaction,
  type SharedOfflineDraft,
  type SharedOfflinePendingState,
} from '@/lib/offline-db';
import { removeOfflineDraft, syncOfflineDrafts } from '@/lib/offline-draft-sync';
import { submitOfflineTransactionDraft } from '@/lib/offline-inward-sync';
import {
  fetchSharedOfflineDraft,
  postSharedOfflineDraft,
  updateSharedOfflineDraft,
} from '@/lib/shared-offline-draft-client';

interface SharedDraftSnapshot {
  allowedTypes?: OfflineTransaction['type'][];
  drafts?: SharedOfflineDraft[];
  pendingSyncStates?: SharedOfflinePendingState[];
  submittedTransactionIds?: string[];
  deletedTransactionIds?: string[];
  countsByType?: Partial<Record<OfflineTransaction['type'], OfflineDraftSyncCounts>>;
}

interface ColdOutwardWrapperProps {
  initialOutwards: any[];
  clients: any[];
  commodities: any[];
  warehouses: any[];
  searchParams?: { [key: string]: string | undefined };
  permissions?: {
    add: boolean;
    edit: boolean;
    delete: boolean;
    post: boolean;
  };
}

export default function ColdOutwardWrapper({ initialOutwards, clients, commodities, warehouses, searchParams, permissions }: ColdOutwardWrapperProps) {
  const router = useRouter();
  const { data: session } = useSession();
  const { t } = useColdTranslation();
  const canAdd = permissions?.add ?? hasPermission(session ?? null, 'outward', 'create');
  const canEdit = permissions?.edit ?? hasPermission(session ?? null, 'outward', 'edit');
  const canDelete = permissions?.delete ?? hasPermission(session ?? null, 'outward', 'delete');
  const canPost = permissions?.post ?? hasPermission(session ?? null, 'outward', 'post');
  const [outwards, setOutwards] = useState(initialOutwards);
  const [offlineDrafts, setOfflineDrafts] = useState<OfflineTransaction[]>([]);
  const [sharedCounts, setSharedCounts] = useState<OfflineDraftSyncCounts>();
  const [online, setOnline] = useState(true);
  const [isSyncingDrafts, setIsSyncingDrafts] = useState(false);
  const [submittingOfflineDraftId, setSubmittingOfflineDraftId] = useState<string>();
  const [sharedDraft, setSharedDraft] = useState<SharedOfflineDraft | null>(null);
  const [isLoadingSharedDraft, setIsLoadingSharedDraft] = useState(
    Boolean(searchParams?.resume) && (canEdit || canPost),
  );
  const resumeId = searchParams?.resume;
  const userId = session?.user?.id;
  const [isAdding, setIsAdding] = useState(
    (Boolean(searchParams?.resume) && (canEdit || canPost)) ||
    (canAdd && (
      searchParams?.action === 'add' ||
      !!searchParams?.qr ||
      !!searchParams?.qrId ||
      !!searchParams?.transferId ||
      !!searchParams?.receiptNo ||
      !!searchParams?.lotNo
    )),
  );

  useEffect(() => {
    let active = true;
    let refreshRunning = false;

    const refreshOfflineDrafts = async () => {
      if (!userId) {
        if (active) {
          setOfflineDrafts([]);
          setSharedCounts(undefined);
          setOnline(navigator.onLine);
        }
        return;
      }
      if (refreshRunning) return;
      refreshRunning = true;
      const onlineNow = navigator.onLine;
      if (active) setOnline(onlineNow);

      try {
        const localEntries = await getOfflineTransactions(userId);
        if (active) {
          setOfflineDrafts(localEntries.filter((entry) => entry.type === 'COLD_OUTWARD'));
        }
        if (!onlineNow) {
          if (active) setSharedCounts(undefined);
          return;
        }

        await syncOfflineDrafts(userId);
        const response = await fetch('/api/offline/drafts', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        const snapshot = await response.json() as SharedDraftSnapshot;
        if (
          !response.ok ||
          !Array.isArray(snapshot.allowedTypes) ||
          !Array.isArray(snapshot.drafts) ||
          !Array.isArray(snapshot.pendingSyncStates) ||
          !Array.isArray(snapshot.submittedTransactionIds) ||
          !Array.isArray(snapshot.deletedTransactionIds)
        ) {
          throw new Error(`Shared Outward Draft refresh failed (${response.status}).`);
        }

        await mergeSharedOfflineDrafts(
          userId,
          snapshot.drafts,
          snapshot.allowedTypes,
          snapshot.submittedTransactionIds,
          snapshot.pendingSyncStates,
          snapshot.deletedTransactionIds,
        );
        const reconciledEntries = await getOfflineTransactions(userId);
        if (active) {
          setOfflineDrafts(reconciledEntries.filter((entry) => entry.type === 'COLD_OUTWARD'));
          setSharedCounts(snapshot.allowedTypes.includes('COLD_OUTWARD')
            ? snapshot.countsByType?.COLD_OUTWARD
            : undefined);
        }
      } catch (error) {
        if (active) setSharedCounts(undefined);
        console.error('Unable to refresh outward Draft synchronization:', error);
      } finally {
        refreshRunning = false;
      }
    };

    const refreshOnOnline = () => {
      if (active) setOnline(navigator.onLine);
      void refreshOfflineDrafts();
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refreshOfflineDrafts();
    };

    void refreshOfflineDrafts();
    const intervalId = window.setInterval(() => void refreshOfflineDrafts(), 20_000);
    window.addEventListener('online', refreshOnOnline);
    window.addEventListener('offline', refreshOnOnline);
    window.addEventListener('focus', refreshOnOnline);
    window.addEventListener('offline-transactions-updated', refreshOnOnline);
    window.addEventListener('offline-draft-sync-requested', refreshOnOnline);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      active = false;
      window.clearInterval(intervalId);
      window.removeEventListener('online', refreshOnOnline);
      window.removeEventListener('offline', refreshOnOnline);
      window.removeEventListener('focus', refreshOnOnline);
      window.removeEventListener('offline-transactions-updated', refreshOnOnline);
      window.removeEventListener('offline-draft-sync-requested', refreshOnOnline);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [userId]);

  useEffect(() => {
    if (canAdd && (searchParams?.action === 'add' || searchParams?.receiptNo || searchParams?.lotNo)) {
      setIsAdding(true);
    }
  }, [canAdd, searchParams]);

  useEffect(() => {
    if (!resumeId) return;
    if (!canEdit && !canPost) {
      toast.error('You do not have permission to edit or post outward drafts.');
      router.replace('/cold/outward');
      return;
    }
    let active = true;
    void fetchSharedOfflineDraft(resumeId, 'COLD_OUTWARD')
      .then((draft) => {
        if (active) setSharedDraft(draft);
      })
      .catch((error) => {
        if (!active) return;
        toast.error(error instanceof Error ? error.message : 'Unable to open this Draft.');
        setIsAdding(false);
        router.replace('/cold/outward');
      })
      .finally(() => {
        if (active) setIsLoadingSharedDraft(false);
      });
    return () => {
      active = false;
    };
  }, [canEdit, canPost, resumeId, router]);

  const refreshData = async () => {
    try {
      const data = await getColdOutwards();
      setOutwards(data);
    } catch (err: any) {
      toast.error(err.message || t('outward.refreshFailed'));
    }
    setIsAdding(false);
    if (resumeId) {
      setSharedDraft(null);
      router.replace('/cold/outward');
    } else if (searchParams?.action) {
      router.replace('/cold/outward');
    }
  };

  const handleToggleAdding = () => {
    if (isAdding && searchParams?.action) {
      router.replace('/cold/outward');
    }
    if (isAdding && resumeId) {
      setSharedDraft(null);
      router.replace('/cold/outward');
    }
    setIsAdding(!isAdding);
  };

  const handleEditOfflineDraft = (draft: OfflineTransaction) => {
    if (!canEdit && !canPost) {
      toast.error('You do not have permission to edit or post outward drafts.');
      return;
    }
    if (draft.remotePendingOnly) {
      toast.error('The Draft payload is still on its source device. Confirm Draft Sync there first.');
      return;
    }

    const route = online && draft.draftSyncState === 'SYNCED' ? '/cold/outward' : '/offline';
    router.push(`${route}?resume=${encodeURIComponent(draft.transactionId)}`);
  };

  const handlePostOfflineDraft = async (draft: OfflineTransaction) => {
    if (!canPost) {
      toast.error('You do not have permission to post outward transactions.');
      return;
    }
    if (!userId || submittingOfflineDraftId) return;
    if (draft.remotePendingOnly) {
      toast.error('The Draft payload is still on its source device. Confirm Draft Sync there first.');
      return;
    }
    if (!online) {
      toast.error('Reconnect before posting this Draft.');
      return;
    }
    if (draft.serverSubmitted) {
      toast.error('This draft was submitted on another device and cannot be submitted again.');
      return;
    }
    setSubmittingOfflineDraftId(draft.transactionId);
    try {
      const result = await submitOfflineTransactionDraft(draft.transactionId, userId, 'COLD_OUTWARD');
      if (!result.success) {
        toast.error(result.error || 'Outward submission failed. The Draft remains on this device.');
        return;
      }
      toast.success('Outward submitted successfully.');
      await refreshData();
      window.dispatchEvent(new Event('offline-draft-sync-requested'));
    } catch (error) {
      console.error('Unable to submit the local cold-storage outward draft:', error);
      toast.error('The Draft remains on this device, but could not be submitted.');
    } finally {
      setSubmittingOfflineDraftId(undefined);
    }
  };

  const handleDiscardOfflineDraft = async (draft: OfflineTransaction) => {
    if (!canDelete) {
      toast.error('You do not have permission to delete outward drafts.');
      return;
    }
    if (!window.confirm('Are you sure you want to delete this Outward Draft?')) return;
    try {
      await removeOfflineDraft(draft);
      toast.success('Outward Draft deleted.');
    } catch (error) {
      console.error('Unable to delete the outward Draft:', error);
      toast.error(error instanceof Error ? error.message : 'Unable to delete this Outward Draft.');
    }
  };

  const uploadableDraftCount = new Set(offlineDrafts
    .filter((draft) =>
      draft.status === 'DRAFT' &&
      !draft.deleted &&
      !draft.serverSubmitted &&
      !draft.remotePendingOnly &&
      draft.draftSyncState !== 'SYNCED',
    )
    .map((draft) => draft.transactionId)).size;
  const pendingSyncCount = sharedCounts?.pending ?? new Set(offlineDrafts
    .filter((draft) =>
      !draft.deleted &&
      !draft.serverSubmitted &&
      draft.draftSyncState !== 'SYNCED',
    )
    .map((draft) => draft.transactionId)).size;

  const handleSyncDrafts = async () => {
    if (!userId || !online || isSyncingDrafts || uploadableDraftCount === 0) return;
    if (!window.confirm(
      `Sync ${uploadableDraftCount} saved Outward Draft${uploadableDraftCount === 1 ? '' : 's'} to your account? They will remain Drafts and will not be posted.`,
    )) return;
    setIsSyncingDrafts(true);
    try {
      await syncOfflineDrafts(userId, { uploadPayloads: true });
      toast.success('Outward Drafts synchronized to your account.');
    } catch (error) {
      console.error('Unable to synchronize confirmed outward Drafts:', error);
      toast.error(error instanceof Error ? error.message : 'Outward Draft synchronization failed.');
    } finally {
      setIsSyncingDrafts(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 mb-6">
        <h1 className="text-3xl font-bold tracking-tight">{t('outward.pageTitle')}</h1>
        <p className="text-slate-500">
          {t('outward.pageDescription')}
        </p>
      </div>
      <Toaster />
      <div className="flex justify-between items-center border-b pb-2">
        <h2 className="text-xl font-semibold">{t('outward.pageTitle')}</h2>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <div
            role="status"
            aria-live="polite"
            className={`inline-flex items-center gap-2 rounded-md px-3 py-2 text-xs font-semibold ${
              !online
                ? 'bg-orange-800 text-white'
                : isSyncingDrafts
                  ? 'bg-blue-800 text-white'
                  : pendingSyncCount > 0
                    ? 'bg-orange-800 text-white'
                    : 'bg-emerald-800 text-white'
            }`}
          >
            {!online
              ? `Offline · ${pendingSyncCount} pending`
              : isSyncingDrafts
                ? `Syncing ${pendingSyncCount} Drafts…`
                : pendingSyncCount > 0
                  ? `Online · ${pendingSyncCount} pending`
                  : 'Online · All synced'}
          </div>
          {uploadableDraftCount > 0 && (
            <Button
              variant="outline"
              disabled={!online || isSyncingDrafts}
              onClick={() => void handleSyncDrafts()}
            >
              {isSyncingDrafts ? 'Syncing…' : `Sync drafts (${uploadableDraftCount})`}
            </Button>
          )}
          {(isAdding || canAdd) && (
            <Button
              onClick={handleToggleAdding}
              variant={isAdding ? "outline" : "destructive"}
            >
              {isAdding ? <><X className="mr-2 h-4 w-4" /> {t('common.cancel')}</> : <><Plus className="mr-2 h-4 w-4" /> {t('outward.addOutward')}</>}
            </Button>
          )}
        </div>
      </div>

      {isAdding && (
        <div className="mb-6">
          {isLoadingSharedDraft ? (
            <p role="status" className="rounded border bg-slate-50 p-4 text-sm text-slate-600">Loading synchronized Draft…</p>
          ) : (
            <ColdOutwardForm
              key={sharedDraft?.transactionId || 'new-outward'}
              clients={clients}
              commodities={commodities}
              warehouses={warehouses}
              onSuccess={refreshData}
              prefillData={searchParams}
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

      <ColdOutwardList
        outwards={outwards}
        draftTransactions={offlineDrafts}
        syncCounts={sharedCounts}
        clients={clients}
        commodities={commodities}
        warehouses={warehouses}
        onEditDraft={handleEditOfflineDraft}
        onPostDraft={(draft) => void handlePostOfflineDraft(draft)}
        onDeleteDraft={handleDiscardOfflineDraft}
        online={online}
        canEdit={canEdit}
        canDelete={canDelete}
        canPost={canPost}
      />
    </div>
  );
}
