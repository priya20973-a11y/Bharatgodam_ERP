'use client';

import { useMemo, useState } from 'react';
import { toast } from 'react-hot-toast';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { getDuplicateLotConflictReason } from '@/lib/cold-inward-draft-domain';
import { enqueueConflictResolution, getOfflineDeviceId } from '@/lib/offline-db';
import type { ColdInwardConflictGroup } from './use-draft-sync';

type ResolutionAction = 'merge' | 'separate' | 'change_lot';

type ConflictMember = ColdInwardConflictGroup['members'][number];

interface ColdInwardConflictModalProps {
  group: ColdInwardConflictGroup | null;
  userId: string;
  online: boolean;
  canResolve?: boolean;
  onClose: () => void;
  onResolved: () => void;
}

const displayTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString();
};

function stackSummary(member: ConflictMember): string {
  return member.stacks.length > 0
    ? member.stacks.map((stack) => `${stack.chamber}/${stack.floor}/${stack.stack}`).join(', ')
    : '-';
}

function mergePreview(members: ConflictMember[]) {
  const first = members[0];
  if (!first) return undefined;
  const stacks = new Map<string, {
    chamber: string;
    floor: string;
    stack: string;
    quantityKg: number;
    bags: number;
  }>();
  for (const member of members) {
    for (const placement of member.stacks) {
      const key = `${placement.chamber}:${placement.floor}:${placement.stack}`;
      const existing = stacks.get(key);
      if (existing) {
        existing.quantityKg += Number(placement.quantityKg) || 0;
        existing.bags += Number(placement.bags) || 0;
      } else {
        stacks.set(key, {
          ...placement,
          quantityKg: Number(placement.quantityKg) || 0,
          bags: Number(placement.bags) || 0,
        });
      }
    }
  }
  return {
    clientName: first.clientName,
    commodity: first.commodity,
    variety: first.variety,
    lotNo: first.lotNo,
    warehouse: first.warehouse,
    grade: first.grade,
    quantityKg: members.reduce((sum, member) => sum + member.quantityKg, 0),
    bags: members.reduce((sum, member) => sum + member.bags, 0),
    stacks: [...stacks.values()],
  };
}

export default function ColdInwardConflictModal({
  group,
  userId,
  online,
  canResolve = false,
  onClose,
  onResolved,
}: ColdInwardConflictModalProps) {
  const [action, setAction] = useState<ResolutionAction>('merge');
  const [newLotNo, setNewLotNo] = useState('');
  const [targetKey, setTargetKey] = useState('');
  const [confirmDifferences, setConfirmDifferences] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const members = useMemo(() => group?.members || [], [group?.members]);
  const mergeAllowed = members.length > 1 && members.every((member) =>
    member.clientId === members[0].clientId &&
    member.commodityId === members[0].commodityId,
  );
  const mergeDifferences = useMemo(() => {
    if (members.length < 2) return [];
    const fields: Array<[string, (member: ConflictMember) => unknown]> = [
      ['Grade', (member) => member.grade],
      ['Warehouse', (member) => member.warehouse],
      ['Stack placements', stackSummary],
      ['Device', (member) => member.deviceId],
      ['Farmer name', (member) => member.mergeFields?.farmerName],
      ['Village name', (member) => member.mergeFields?.villageName],
      ['Stock type', (member) => member.mergeFields?.stockType],
      ['Grading applied', (member) => member.mergeFields?.gradingApplied],
      ['Grading charge type', (member) => member.mergeFields?.gradingChargeType],
      ['Grading rate', (member) => member.mergeFields?.gradingRate],
    ];
    return fields
      .filter(([, getValue]) => members.some((member) => getValue(member) !== getValue(members[0])))
      .map(([label]) => label);
  }, [members]);
  const preview = useMemo(() => mergePreview(members), [members]);
  const effectiveTargetKey = targetKey || (members[0]
    ? `${members[0].transactionId}:${members[0].lineIndex}`
    : '');
  const [selectedDraftId, selectedLineIndex] = effectiveTargetKey.split(':');

  const submit = async () => {
    if (!group || !userId) return;
    if (!canResolve) {
      toast.error('You do not have permission to resolve inward conflicts.');
      return;
    }
    if (action === 'merge' && !mergeAllowed) {
      toast.error('Merge requires the same client and commodity.');
      return;
    }
    if (action === 'merge' && mergeDifferences.length > 0 && !confirmDifferences) {
      toast.error('Confirm the differing fields before merging.');
      return;
    }
    if (action === 'change_lot' && (!newLotNo.trim() || newLotNo.trim() === '-')) {
      toast.error('Enter a non-empty Lot No. other than "-".');
      return;
    }

    const requestId = crypto.randomUUID();
    const deviceId = getOfflineDeviceId();
    const request = {
      requestId,
      userId,
      groupId: group._id,
      expectedVersion: group.version,
      action,
      ...(action === 'change_lot'
        ? {
          newLotNo: newLotNo.trim(),
          targetDraftId: selectedDraftId,
          targetLineIndex: Number(selectedLineIndex),
        }
        : {}),
      ...(action === 'merge' ? { confirmDifferences: true } : {}),
      deviceId,
    } as const;

    setIsSaving(true);
    try {
      if (!online || !navigator.onLine) {
        await enqueueConflictResolution(request);
        toast.success('Resolution queued. It will be revalidated and synced when you reconnect.');
        onClose();
        return;
      }

      const response = await fetch(`/api/offline/conflicts/${encodeURIComponent(group._id)}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        credentials: 'same-origin',
        body: JSON.stringify({
          requestId,
          expectedVersion: group.version,
          action,
          ...(action === 'change_lot'
            ? {
              newLotNo: newLotNo.trim(),
              targetDraftId: selectedDraftId,
              targetLineIndex: Number(selectedLineIndex),
            }
            : {}),
          ...(action === 'merge' ? { confirmDifferences: true } : {}),
          deviceId,
        }),
      });
      const result = await response.json() as { success?: boolean; error?: string };
      if (!response.ok || !result.success) {
        throw new Error(result.error || `Conflict resolution failed (${response.status}).`);
      }
      toast.success('Conflict resolved and synced to all devices.');
      onResolved();
      onClose();
    } catch (error) {
      console.error('Unable to resolve the Inward Lot No. conflict:', error);
      toast.error(error instanceof Error ? error.message : 'Conflict resolution failed.');
    } finally {
      setIsSaving(false);
    }
  };

  if (!group) return null;

  const fields: Array<[string, (member: ConflictMember) => string]> = [
    ['Client Name', (member) => member.clientName || '-'],
    ['Commodity / variety', (member) => `${member.commodity || '-'}${member.variety ? ` / ${member.variety}` : ''}`],
    ['Lot No.', (member) => member.lotNo || '-'],
    ['Warehouse', (member) => member.warehouse || '-'],
    ['Chamber / Floor / Stack', stackSummary],
    ['Grade', (member) => member.grade || '-'],
    ['Quantity', (member) => `${member.quantityKg} kg`],
    ['Bags', (member) => String(member.bags)],
    ['Device ID', (member) => member.deviceId || 'unknown'],
    ['Creation Date & Time', (member) => displayTime(member.createdAt)],
  ];

  return (
    <Dialog open={!!group} onOpenChange={(open) => { if (!open && !isSaving) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Resolve Lot No. {group.lotNo}</DialogTitle>
          <DialogDescription>
            {getDuplicateLotConflictReason(
              group.lotNo,
              new Set(members.map((member) => member.transactionId)).size,
            )} The resolution is shared with every device on this account.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 md:grid-cols-2">
          {members.map((member, index) => (
            <section key={`${member.transactionId}:${member.lineIndex}`} className="rounded-md border p-3">
              <h3 className="mb-2 font-semibold">Draft {index + 1}</h3>
              <dl className="space-y-1 text-sm">
                {fields.map(([label, getValue]) => {
                  const value = getValue(member);
                  const differs = members.some((candidate) => getValue(candidate) !== value);
                  return (
                    <div
                      key={label}
                      className={`grid grid-cols-[minmax(8rem,0.8fr)_minmax(0,1.2fr)] gap-2 rounded px-1 py-0.5 ${
                        differs ? 'bg-yellow-100 text-slate-950' : ''
                      }`}
                    >
                      <dt className="font-medium">{label}</dt>
                      <dd className={label === 'Device ID' ? 'break-all font-mono' : 'break-words'}>
                        {value}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </section>
          ))}
        </div>

        <fieldset className="space-y-3">
          <legend className="mb-2 font-semibold">Resolution</legend>
          <label className="flex items-start gap-2 rounded border p-3">
            <input
              type="radio"
              name="conflict-resolution"
              value="merge"
              checked={action === 'merge'}
              disabled={!mergeAllowed}
              onChange={() => setAction('merge')}
            />
            <span>
              <span className="block font-medium">Merge into one draft</span>
              <span className="block text-sm text-slate-600">
                {mergeAllowed
                  ? 'Sum quantities and bags, and combine matching stack placements.'
                  : 'Unavailable: client and commodity/variety must match.'}
              </span>
            </span>
          </label>
          {mergeAllowed && preview && (
            <div className="ml-6 rounded bg-slate-50 p-3 text-sm text-slate-950">
              <p className="font-semibold">Merged result preview</p>
              <p>{preview.clientName} · {preview.commodity}{preview.variety ? ` (${preview.variety})` : ''} · Lot {preview.lotNo}</p>
              <p>{preview.quantityKg} kg · {preview.bags} bags · Grade: {preview.grade || '-'}</p>
              <p>Stacks: {preview.stacks.map((stack) =>
                `${stack.chamber}/${stack.floor}/${stack.stack} (${stack.quantityKg} kg, ${stack.bags} bags)`,
              ).join(', ') || '-'}</p>
            </div>
          )}
          {mergeDifferences.length > 0 && mergeAllowed && (
            <label className="ml-6 flex items-start gap-2 rounded border border-amber-700 bg-amber-50 p-3 text-sm text-slate-900">
              <input
                type="checkbox"
                checked={confirmDifferences}
                onChange={(event) => setConfirmDifferences(event.target.checked)}
              />
              <span>Please confirm these differing fields will use the first draft&apos;s values: {mergeDifferences.join(', ')}.</span>
            </label>
          )}
          <label className="flex items-start gap-2 rounded border p-3">
            <input
              type="radio"
              name="conflict-resolution"
              value="separate"
              checked={action === 'separate'}
              onChange={() => setAction('separate')}
            />
            <span>
              <span className="block font-medium">Keep separate</span>
              <span className="block text-sm text-slate-600">
                Assign unique Lot Nos. such as {group.lotNo}-A, {group.lotNo}-B.
              </span>
            </span>
          </label>
          <label className="flex flex-col gap-2 rounded border p-3">
            <span className="flex items-start gap-2">
              <input
                type="radio"
                name="conflict-resolution"
                value="change_lot"
                checked={action === 'change_lot'}
                onChange={() => setAction('change_lot')}
              />
              <span className="font-medium">Change Lot No.</span>
            </span>
            {action === 'change_lot' && (
              <div className="grid gap-2 sm:grid-cols-2">
                <select
                  aria-label="Draft to rename"
                  value={targetKey || `${members[0].transactionId}:${members[0].lineIndex}`}
                  onChange={(event) => setTargetKey(event.target.value)}
                  className="h-9 rounded border border-slate-400 bg-white px-2 text-sm text-slate-950"
                >
                  {members.map((member, index) => (
                    <option key={`${member.transactionId}:${member.lineIndex}`} value={`${member.transactionId}:${member.lineIndex}`}>
                      Draft {index + 1} · {member.clientName}
                    </option>
                  ))}
                </select>
                <input
                  aria-label="New Lot No."
                  value={newLotNo}
                  onChange={(event) => setNewLotNo(event.target.value)}
                  placeholder="Enter a unique Lot No."
                  className="h-9 rounded border border-slate-400 bg-white px-2 text-sm text-slate-950"
                />
              </div>
            )}
          </label>
        </fieldset>

        <p className="text-xs text-slate-600">
          {online
            ? 'The change is applied atomically and becomes visible on all devices.'
            : 'You are offline. This choice will be queued and checked again by the server when you reconnect.'}
        </p>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={isSaving}>Cancel</Button>
          <Button
            type="button"
            onClick={() => void submit()}
            disabled={
              !canResolve ||
              isSaving ||
              (action === 'merge' && (!mergeAllowed || (mergeDifferences.length > 0 && !confirmDifferences))) ||
              (action === 'change_lot' && !newLotNo.trim())
            }
          >
            {isSaving ? 'Saving…' : 'Resolve and sync'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
