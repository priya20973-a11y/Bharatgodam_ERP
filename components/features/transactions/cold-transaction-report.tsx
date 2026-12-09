'use client';

import { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { format } from 'date-fns';
import { Download, Trash2, Edit, Search, ArrowDownToLine, ArrowUpFromLine } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { toast } from 'react-hot-toast';
import { deleteColdTransaction } from '@/app/actions/cold-transaction-report-actions';
import { useColdTranslation } from '@/components/providers/cold-language-provider';
import { useSession } from 'next-auth/react';
import { hasPermission } from '@/lib/permissions';
import ColdEditTransactionModal from './cold-edit-transaction-modal';
import { formatChamberDisplay, formatFloorDisplay } from '@/lib/utils/cold-naming';

interface ColdTransactionReportProps {
  filterOptions: { clients: string[], warehouses: string[], chambers: string[], months: string[] };
  permissions?: {
    inwardEdit: boolean;
    inwardDelete: boolean;
    outwardEdit: boolean;
    outwardDelete: boolean;
  };
}

export default function ColdTransactionReport({ filterOptions, permissions }: ColdTransactionReportProps) {
    const { t, formatNumber } = useColdTranslation();
  const { data: session } = useSession();
  const canEditInward = permissions?.inwardEdit ?? hasPermission(session ?? null, 'inward', 'edit');
  const canDeleteInward = permissions?.inwardDelete ?? hasPermission(session ?? null, 'inward', 'delete');
  const canEditOutward = permissions?.outwardEdit ?? hasPermission(session ?? null, 'outward', 'edit');
  const canDeleteOutward = permissions?.outwardDelete ?? hasPermission(session ?? null, 'outward', 'delete');
  const [transactions, setTransactions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [search, setSearch] = useState('');
  const [receiptSearch, setReceiptSearch] = useState('');
  const [lotNoSearch, setLotNoSearch] = useState('');
  const [clientFilter, setClientFilter] = useState('ALL');
  const [warehouseFilter, setWarehouseFilter] = useState('ALL');
  const [chamberFilter, setChamberFilter] = useState('ALL');
  const [monthFilter, setMonthFilter] = useState('ALL');
  const [isDailyReport, setIsDailyReport] = useState(false);
  const [fromDateFilter, setFromDateFilter] = useState(() => format(new Date(), 'yyyy-MM-dd'));
  const [toDateFilter, setToDateFilter] = useState(() => format(new Date(), 'yyyy-MM-dd'));

  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingTxnId, setEditingTxnId] = useState('');
  const [editingTxnType, setEditingTxnType] = useState<'INWARD' | 'OUTWARD'>('INWARD');

  const clients = filterOptions?.clients || [];
  const warehouses = filterOptions?.warehouses || [];
  const chambers = filterOptions?.chambers || [];
  const months = filterOptions?.months || [];

  useEffect(() => {
    const fetchTimer = setTimeout(async () => {
      setLoading(true);
      try {
        const { getColdTransactions } = await import('@/app/actions/cold-transaction-report-actions');
        const res = await getColdTransactions({
          page,
          limit: pageSize,
          search,
          receiptSearch,
          lotNoSearch,
          clientFilter,
          warehouseFilter,
          chamberFilter,
          monthFilter: isDailyReport ? 'ALL' : monthFilter,
          fromDate: isDailyReport ? fromDateFilter : undefined,
          toDate: isDailyReport ? toDateFilter : undefined
        });
        setTransactions(res.transactions || []);
        setTotalCount(res.totalCount || 0);
      } catch (err: any) {
        toast.error('Failed to load transactions');
      } finally {
        setLoading(false);
      }
    }, 500); // debounce
    return () => clearTimeout(fetchTimer);
  }, [page, search, receiptSearch, lotNoSearch, clientFilter, warehouseFilter, chamberFilter, monthFilter, isDailyReport, fromDateFilter, toDateFilter]);

  // When filters change, reset page to 1
  useEffect(() => {
    setPage(1);
  }, [search, receiptSearch, lotNoSearch, clientFilter, warehouseFilter, chamberFilter, monthFilter, isDailyReport, fromDateFilter, toDateFilter]);

  const groupedTransactions = useMemo(() => {
    const grouped: any[] = [];
    const receiptMap = new Map<string, any>();
    
    transactions.forEach(txn => {
      if (txn.type === 'OUTWARD' && txn.receiptNumber) {
        const key = `OUT_${txn.receiptNumber}`;
        if (!receiptMap.has(key)) {
          receiptMap.set(key, { 
            ...txn, 
            groupedIds: [txn._id],
            groupedLocations: [{
              chamberNo: txn.chamberNo,
              chamberName: txn.chamberName,
              floorNo: txn.floorNo,
              floorName: txn.floorName,
              stackNo: txn.stackNo,
              quantityKg: txn.quantityKg,
              bagsCount: txn.bagsCount || txn.jin || txn.mixed || txn.totalBags || 0
            }]
          });
          grouped.push(receiptMap.get(key));
        } else {
          const group = receiptMap.get(key);
          group.quantityKg = (group.quantityKg || 0) + (txn.quantityKg || 0);
          group.totalBags = (group.totalBags ?? 0) + (txn.totalBags ?? ((txn.bagsCount || 0) + (txn.jin || 0) + (txn.mixed || 0)));
          group.bagsCount = group.totalBags;
          group.groupedIds.push(txn._id);
          group.groupedLocations.push({
            chamberNo: txn.chamberNo,
            chamberName: txn.chamberName,
            floorNo: txn.floorNo,
            floorName: txn.floorName,
            stackNo: txn.stackNo,
            quantityKg: txn.quantityKg,
            bagsCount: txn.bagsCount || txn.jin || txn.mixed || txn.totalBags || 0
          });
        }
      } else {
        grouped.push(txn);
      }
    });
    return grouped;
  }, [transactions]);

  const handleDelete = async (id: string | string[], type: string) => {
    if (type === 'OWNERSHIP TRANSFER') {
      toast.error('Cannot delete ownership transfers from this report.');
      return;
    }
    const canDelete = type === 'INWARD' ? canDeleteInward : canDeleteOutward;
    if (!canDelete) {
      toast.error('You do not have permission to delete this transaction.');
      return;
    }
    if (!confirm(t('transactions.deleteConfirm'))) return;

    try {
      const { deleteColdTransaction } = await import('@/app/actions/cold-transaction-report-actions');
      if (Array.isArray(id)) {
        let allSuccess = true;
        for (const singleId of id) {
          const res = await deleteColdTransaction(singleId, type as 'INWARD' | 'OUTWARD');
          if (res.success) {
            setTransactions(prev => prev.filter(txn => txn._id !== singleId));
          } else {
            toast.error(res.error || t('transactions.deleteFailed'));
            allSuccess = false;
          }
        }
        if (allSuccess) toast.success(t('transactions.deleteSuccess'));
      } else {
        const res = await deleteColdTransaction(id, type as 'INWARD' | 'OUTWARD');
        if (res.success) {
          toast.success(t('transactions.deleteSuccess'));
          setTransactions(prev => prev.filter(txn => txn._id !== id));
        } else {
          toast.error(res.error || t('transactions.deleteFailed'));
        }
      }
    } catch (err: any) {
      toast.error(t('transactions.unexpectedError'));
    }
  };

  const exportCSV = async () => {
    toast.loading('Preparing CSV export...', { id: 'csv-export' });
    try {
      const { getColdTransactions } = await import('@/app/actions/cold-transaction-report-actions');
      const res = await getColdTransactions({
        fetchAll: true,
        search,
        receiptSearch,
        lotNoSearch,
        clientFilter,
        warehouseFilter,
        chamberFilter,
        monthFilter: isDailyReport ? 'ALL' : monthFilter,
        fromDate: isDailyReport ? fromDateFilter : undefined,
        toDate: isDailyReport ? toDateFilter : undefined
      });
      
      const allTxns = res.transactions || [];
      
      const groupedExport: any[] = [];
      const receiptMap = new Map<string, any>();
      allTxns.forEach((txn: any) => {
        if (txn.type === 'OUTWARD' && txn.receiptNumber) {
          const key = `OUT_${txn.receiptNumber}`;
          if (!receiptMap.has(key)) {
            receiptMap.set(key, { 
              ...txn, 
              groupedLocations: [{
                chamberNo: txn.chamberNo,
                chamberName: txn.chamberName,
                floorNo: txn.floorNo,
                floorName: txn.floorName,
                stackNo: txn.stackNo,
                quantityKg: txn.quantityKg,
                bagsCount: txn.bagsCount || txn.jin || txn.mixed || txn.totalBags || 0
              }]
            });
            groupedExport.push(receiptMap.get(key));
          } else {
            const group = receiptMap.get(key);
            group.quantityKg = (group.quantityKg || 0) + (txn.quantityKg || 0);
            group.totalBags = (group.totalBags ?? 0) + (txn.totalBags ?? ((txn.bagsCount || 0) + (txn.jin || 0) + (txn.mixed || 0)));
            group.bagsCount = group.totalBags;
            group.groupedLocations.push({
              chamberNo: txn.chamberNo,
              chamberName: txn.chamberName,
              floorNo: txn.floorNo,
              floorName: txn.floorName,
              stackNo: txn.stackNo,
              quantityKg: txn.quantityKg,
              bagsCount: txn.bagsCount || txn.jin || txn.mixed || txn.totalBags || 0
            });
          }
        } else {
          groupedExport.push(txn);
        }
      });

      const headers = [
        t('transactions.typeHeader'), 
        t('transactions.dateHeader'), 
        t('transactions.clientHeader'),
        t('transactions.commodityHeader'), 
        t('transactions.locationHeader'), 
        'Grade',
        'Lot No',
        'Weighbridge Slip No',
        'Receipt No',
        t('inward.chamberHeader'), 
        t('inward.floorHeader'), 
        t('inward.stackHeader'), 
        t('transactions.qtyHeader'), 
        t('transactions.bagsHeader')
      ];
      const rows = groupedExport.map(txn => {
        let typeLabel = txn.type === 'INWARD' ? t('transactions.inward') : t('transactions.outward');
        if (txn.type === 'OWNERSHIP TRANSFER') typeLabel = 'OWNERSHIP TRANSFER';

        let clientLabel = txn.client?.name || '';
        if (txn.type === 'OWNERSHIP TRANSFER') {
          if (txn.transferType === 'Purchase') {
            clientLabel = `${txn.previousClient?.name || ''} -> Warehouse (${txn.warehouse?.name || ''})`;
          } else {
            clientLabel = `${txn.client?.name || ''} (From: ${txn.previousClient?.name || ''})`;
          }
        } else if (txn.client?.clientType === 'PURCHASE') {
          clientLabel = `Warehouse (${txn.client?.name})`;
        }

        if (txn.carryOverClientName) {
          clientLabel += ` - C/o: ${txn.carryOverClientName}`;
        }

        return [
          typeLabel,
          txn.date ? format(new Date(txn.date), 'yyyy-MM-dd') : '',
          clientLabel,
          `${txn.commodity?.name || ''} (${txn.commodity?.type || ''})`,
          txn.warehouse?.name || '',
          txn.gradingType === 'Wet' ? 'Wet' : txn.gradingType === 'Grading' ? 'Grading' : '-',
          txn.lotNo || '-',
          txn.weighbridgeSlipNo || '-',
          txn.receiptNumber || '-',
          txn.groupedLocations
            ? Array.from(new Set(txn.groupedLocations.map((l: any) => l.chamberNo || l.chamberName))).filter(Boolean).join(', ')
            : txn.chamberNo ? Array.from(new Set(txn.chamberNo.split(/[;,]/).map((c: string) => c.trim()).filter(Boolean))).join(', ') : '',
          txn.groupedLocations
            ? Array.from(new Set(txn.groupedLocations.map((l: any) => l.floorNo || l.floorName))).filter(Boolean).join(', ')
            : txn.floorNo,
          txn.groupedLocations
            ? Array.from(new Set(txn.groupedLocations.map((l: any) => l.stackNo))).filter(Boolean).join(', ')
            : txn.stackNo,
          formatNumber(txn.quantityKg),
          formatNumber(txn.totalBags ?? ((txn.bagsCount || 0) + (txn.jin || 0) + (txn.mixed || 0)))
        ];
      });
      
      const csvContent = [
        headers.join(','),
        ...rows.map(r => r.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      ].join('\n');
      
      const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `cold_transactions_${format(new Date(), 'yyyyMMdd')}.csv`;
      link.click();
      toast.success('Export downloaded!', { id: 'csv-export' });
    } catch (err) {
      toast.error('Failed to export', { id: 'csv-export' });
    }
  };

  const downloadInvoice = (id: string, type: string) => {
    const queryType = type === 'OWNERSHIP TRANSFER' ? 'transfer' : type.toLowerCase();
    window.open(`/api/cold/receipt/html?id=${id}&type=${queryType}`, '_blank');
  };

  return (
    <div className="space-y-4">
      <div className="bg-white p-4 rounded-lg border border-slate-200 shadow-sm space-y-3">
        {/* Search Inputs Row */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
            <Input
              placeholder={t('transactions.searchTransactions') || "Search Transaction..."}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 pr-3 w-full"
            />
          </div>

          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
            <Input
              placeholder="Search Receipt No..."
              value={receiptSearch}
              onChange={(e) => setReceiptSearch(e.target.value)}
              className="pl-9 pr-3 w-full"
            />
          </div>

          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
            <Input
              placeholder="Search Lot No..."
              value={lotNoSearch}
              onChange={(e) => setLotNoSearch(e.target.value)}
              className="pl-9 pr-3 w-full"
            />
          </div>
        </div>

        {/* Filters and Actions Row */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex-1 min-w-[150px]">
            <Select value={clientFilter} onValueChange={setClientFilter}>
              <SelectTrigger><SelectValue placeholder={t('transactions.allClients')} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">{t('transactions.allClients')}</SelectItem>
                {clients.map((c: any) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div className="flex-1 min-w-[150px]">
            <Select value={warehouseFilter} onValueChange={(val) => { setWarehouseFilter(val); setChamberFilter('ALL'); }}>
              <SelectTrigger><SelectValue placeholder={t('transactions.allWarehouses')} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">{t('transactions.allWarehouses')}</SelectItem>
                {warehouses.map((w: any) => <SelectItem key={w} value={w}>{w}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div className="flex-1 min-w-[150px]">
            <Select value={chamberFilter} onValueChange={setChamberFilter} disabled={warehouseFilter === 'ALL'}>
              <SelectTrigger><SelectValue placeholder="All Chambers" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Chambers</SelectItem>
                {chambers.map((c: any) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {isDailyReport ? (
            <div className="flex items-center space-x-2 flex-1 min-w-[240px]">
              <Input type="date" value={fromDateFilter} onChange={e => setFromDateFilter(e.target.value)} title="From Date" className="w-full text-xs sm:text-sm" />
              <Input type="date" value={toDateFilter} onChange={e => setToDateFilter(e.target.value)} title="To Date" className="w-full text-xs sm:text-sm" />
            </div>
          ) : (
            <div className="flex-1 min-w-[150px]">
              <Select value={monthFilter} onValueChange={setMonthFilter}>
                <SelectTrigger><SelectValue placeholder={t('transactions.allMonths')} /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">{t('transactions.allMonths')}</SelectItem>
                  {months.map((m: any) => <SelectItem key={m} value={m}>{format(new Date(`${m}-01`), 'MMM yyyy')}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}

          <Button
            onClick={() => setIsDailyReport(!isDailyReport)}
            variant={isDailyReport ? "default" : "outline"}
            className={`font-semibold shrink-0 w-full sm:w-auto ${isDailyReport ? 'bg-indigo-600 hover:bg-indigo-700 text-white' : ''}`}
          >
            Daily Report
          </Button>

          <Button variant="outline" onClick={exportCSV} className="shrink-0 w-full sm:w-auto">
            <Download className="mr-2 h-4 w-4" /> {t('transactions.exportCsv')}
          </Button>
        </div>
      </div>

      <div className="rounded-md border bg-white shadow-sm overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="bg-slate-50">
              <TableHead className="font-semibold">{t('transactions.typeHeader')}</TableHead>
              <TableHead className="font-semibold">{t('transactions.dateHeader')}</TableHead>
              <TableHead className="font-semibold">{t('transactions.clientHeader')}</TableHead>
              <TableHead className="font-semibold">{t('transactions.commodityHeader')}</TableHead>
              <TableHead className="font-semibold">{t('transactions.locationHeader')}</TableHead>
              <TableHead className="font-semibold">{t('inward.grade')}</TableHead>
              <TableHead className="font-semibold">Lot No.</TableHead>
              <TableHead className="font-semibold">Weighbridge Slip No</TableHead>
              <TableHead className="font-semibold">Receipt No</TableHead>
              <TableHead className="text-right font-semibold">{t('transactions.qtyHeader')} (KG)</TableHead>
              <TableHead className="text-right font-semibold">Units</TableHead>
              <TableHead className="text-right font-semibold">{t('transactions.actionsHeader')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={12} className="h-24 text-center text-slate-500">
                  Loading transactions...
                </TableCell>
              </TableRow>
            ) : groupedTransactions.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="h-24 text-center text-slate-500">
                  {t('transactions.noTransactions')}
                </TableCell>
              </TableRow>
            ) : (
              groupedTransactions.map((txn) => (
                <TableRow key={txn._id} className="hover:bg-slate-50/50 transition-colors">
                  <TableCell>
                    {txn.type === 'OWNERSHIP TRANSFER' ? (
                      <span className="px-2 py-1 rounded text-xs font-medium bg-cyan-50 text-cyan-700 border border-cyan-200">
                        OWNERSHIP TRANSFER
                      </span>
                    ) : txn.client?.clientType === 'PURCHASE' ? (
                      <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-200">
                        Purchase Stock ({txn.type === 'INWARD' ? 'In' : 'Out'})
                      </Badge>
                    ) : (
                      <div className="flex flex-col gap-1 items-start">
                        <Badge variant="outline" className={txn.type === 'INWARD' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-rose-50 text-rose-700 border-rose-200'}>
                          {txn.type === 'INWARD' ? <ArrowDownToLine className="w-3 h-3 mr-1" /> : <ArrowUpFromLine className="w-3 h-3 mr-1" />}
                          {txn.type === 'INWARD' ? t('transactions.inward') : t('transactions.outward')}
                        </Badge>
                        {(txn.stockType === 'Purchase' || txn.stockType === 'Both') && (
                          <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-200 text-[10px] py-0">
                            {txn.stockType === 'Both' ? 'Self + Purchase' : 'Purchase Stock'}
                          </Badge>
                        )}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-slate-600">
                    {txn.date ? format(new Date(txn.date), 'dd/MM/yyyy') : '-'}
                  </TableCell>
                  <TableCell className="font-medium text-slate-900">
                    {txn.type === 'OWNERSHIP TRANSFER' ? (
                      txn.transferType === 'Purchase' ? (
                        <div>
                          <span>{txn.previousClient?.name || '-'}</span>
                          <div className="text-xs font-normal text-slate-500 mt-0.5">
                            → Warehouse ({txn.warehouse?.name || '-'})
                          </div>
                        </div>
                      ) : (
                        <div>
                          <span>{txn.client?.name || '-'}</span>
                          <div className="text-xs font-normal text-slate-500 mt-0.5">
                            From: {txn.previousClient?.name || '-'}
                          </div>
                        </div>
                      )
                    ) : txn.client?.clientType === 'PURCHASE' ? (
                      <span className="text-purple-700 font-bold">Warehouse ({txn.client?.name})</span>
                    ) : (
                      <>{txn.client?.name || '-'}{txn.carryOverClientName ? ` - C/o: ${txn.carryOverClientName}` : ''}</>
                    )}
                    {txn.farmerName && <div className="text-xs font-normal text-slate-500 mt-0.5">{t('outward.farmerPrefix')}{txn.farmerName}</div>}
                  </TableCell>
                  <TableCell className="text-slate-700">
                    <div className="font-medium">{txn.commodity?.name} ({txn.commodity?.type})</div>
                    {txn.commodity?.unit && (
                      <div className="flex flex-wrap gap-1 mt-1">
                        <span className="text-[10px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded border border-slate-200">
                          {txn.commodity.unit}{txn.commodity.siUnit ? ` / ${txn.commodity.siUnit}` : ''}
                        </span>
                        {txn.commodity.priceCalculationBasedOn && (
                          <span className="text-[10px] bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded border border-indigo-200 font-medium">
                            Calc: {txn.commodity.priceCalculationBasedOn}
                          </span>
                        )}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-slate-600 text-xs">
                    <div className="space-y-1">
                      <span className="font-semibold text-slate-800">{txn.warehouse?.name}</span>
                      {txn.groupedLocations && txn.groupedLocations.length > 0 ? (
                        txn.groupedLocations.map((s: any, idx: number) => (
                          <Link 
                            key={idx}
                            href={`/cold/floor-mapping?warehouseId=${txn.warehouse?._id}&chamberNo=${s.chamberNo || s.chamberName}&floorNo=${s.floorNo}&stackNo=${s.stackNo}`}
                            className="hover:text-blue-600 hover:underline transition-colors block text-[11px]"
                          >
                            {formatChamberDisplay(s.chamberName || s.chamberNo, s.chamberNo)}.{formatFloorDisplay(s.floorName || s.floorNo, s.floorNo)}.S{s.stackNo}
                            {s.quantityKg ? ` (${s.quantityKg} KG${s.bagsCount ? `, ${s.bagsCount} bags` : ''})` : ''}
                          </Link>
                        ))
                      ) : txn.stackAllocations && txn.stackAllocations.length > 0 ? (
                        txn.stackAllocations.map((s: any, idx: number) => (
                          <Link 
                            key={idx}
                            href={`/cold/floor-mapping?warehouseId=${txn.warehouse?._id}&chamberNo=${s.chamberNo || s.chamberName}&floorNo=${s.floorNo}&stackNo=${s.stackNo}`}
                            className="hover:text-blue-600 hover:underline transition-colors block text-[11px]"
                          >
                            {formatChamberDisplay(s.chamberName || s.chamberNo, s.chamberNo)}.{formatFloorDisplay(s.floorName || s.floorNo, s.floorNo)}.S{s.stackNo}
                            {s.allocatedWeight ? ` (${s.allocatedWeight} KG${s.bagsCount ? `, ${s.bagsCount} bags` : ''})` : ''}
                          </Link>
                        ))
                      ) : (
                        <Link 
                          href={`/cold/floor-mapping?warehouseId=${txn.warehouse?._id}&chamberNo=${txn.chamberNo}&floorNo=${txn.floorNo}&stackNo=${txn.stackNo}`}
                          className="hover:text-blue-600 hover:underline transition-colors block text-[11px]"
                        >
                          {formatChamberDisplay(txn.chamberName || txn.chamberNo, txn.chamberNo)}.{formatFloorDisplay(txn.floorName || txn.floorNo, txn.floorNo)}.S{txn.stackNo}
                        </Link>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-slate-700 text-sm">
                    {txn.gradingType === 'Wet' ? 'Wet' : txn.gradingType === 'Grading' ? 'Grading' : '-'}
                  </TableCell>
                  <TableCell className="text-slate-700 text-sm">
                    {txn.lotNo || '-'}
                  </TableCell>
                  <TableCell className="text-slate-700 text-sm">
                    {txn.weighbridgeSlipNo || '-'}
                  </TableCell>
                  <TableCell className="text-slate-700 text-sm">
                    {txn.receiptNumber || '-'}
                  </TableCell>
                  <TableCell className="text-right font-medium text-slate-900">{formatNumber(txn.quantityKg)}</TableCell>
                  <TableCell className="text-right text-slate-700">{formatNumber(txn.totalBags ?? ((txn.bagsCount || 0) + (txn.jin || 0) + (txn.mixed || 0)))} {txn.commodity?.unit ? txn.commodity.unit : ''}</TableCell>
                  <TableCell className="text-right space-x-2">
                    <Button 
                      variant="ghost" 
                      size="sm"
                      className="text-blue-600 hover:bg-blue-50"
                      onClick={() => downloadInvoice(txn._id, txn.type)}
                      title={t('transactions.downloadInvoice')}
                    >
                      <Download className="h-4 w-4" />
                    </Button>
                    {txn.type !== 'OWNERSHIP TRANSFER' &&
                      (txn.type === 'INWARD' ? canEditInward : canEditOutward) && (
                      <Button 
                        variant="ghost" 
                        size="sm"
                        className="text-slate-400 hover:text-slate-600"
                        onClick={() => {
                          setEditingTxnId(txn._id);
                          setEditingTxnType(txn.type as 'INWARD' | 'OUTWARD');
                          setEditModalOpen(true);
                        }}
                        title={t('transactions.edit')}
                      >
                        <Edit className="h-4 w-4" />
                      </Button>
                    )}
                    {txn.type !== 'OWNERSHIP TRANSFER' &&
                      (txn.type === 'INWARD' ? canDeleteInward : canDeleteOutward) && (
                      <Button 
                        variant="ghost" 
                        size="sm"
                        className="text-rose-500 hover:bg-rose-50"
                        onClick={() => handleDelete(txn.groupedIds || txn._id, txn.type)}
                        title={t('transactions.delete')}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      
      {/* Pagination Controls */}
      {!loading && totalCount > 0 && (
        <div className="flex items-center justify-between px-2 py-4">
          <div className="text-sm text-slate-500">
            Showing {(page - 1) * pageSize + 1} to {Math.min(page * pageSize, totalCount)} of {totalCount} entries
          </div>
          <div className="flex items-center space-x-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page === 1}
            >
              Previous
            </Button>
            <div className="text-sm font-medium text-slate-700">
              Page {page} of {Math.ceil(totalCount / pageSize)}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage(p => p + 1)}
              disabled={page >= Math.ceil(totalCount / pageSize)}
            >
              Next
            </Button>
          </div>
        </div>
      )}

      {editModalOpen && (
        <ColdEditTransactionModal
          isOpen={editModalOpen}
          onClose={() => setEditModalOpen(false)}
          transactionId={editingTxnId}
          transactionType={editingTxnType}
          onSuccess={() => {
            // Because initialTransactions comes from server component wrapper, 
            // the simplest way to refresh is full page reload or trigger a router refresh.
            // Since we're in a client component, we can use window.location.reload()
            window.location.reload();
          }}
        />
      )}
    </div>
  );
}
