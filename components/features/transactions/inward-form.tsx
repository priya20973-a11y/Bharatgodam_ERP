'use client';

import React, { useEffect, useState, useTransition, useRef, useId } from 'react';
import { useForm, useWatch, Controller, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { useRouter, useSearchParams } from 'next/navigation';
import { differenceInDays, parseISO } from 'date-fns';
import { motion, AnimatePresence } from 'framer-motion';
import { processInward } from '@/app/actions/transaction-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from 'react-hot-toast';
import { Loader2, Calculator, Calendar, Info, Scale, Camera, Trash2, Upload, ImageIcon } from 'lucide-react';
import { useSession } from 'next-auth/react';
import { getDropdownDisplayName } from '@/lib/utils';
import InwardReceiptSuccessDialog, { InwardReceiptDialogData } from './inward-receipt-success-dialog';
import { ChevronDown, ChevronUp, FileText } from 'lucide-react';

const compressImageFile = (file: File): Promise<string> => {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Selected file must be an image'));
      return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_DIM = 1000;
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > MAX_DIM) {
            height = Math.round((height * MAX_DIM) / width);
            width = MAX_DIM;
          }
        } else {
          if (height > MAX_DIM) {
            width = Math.round((width * MAX_DIM) / height);
            height = MAX_DIM;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(e.target?.result as string);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.75);
        resolve(dataUrl);
      };
      img.onerror = () => reject(new Error('Failed to load image for compression'));
      img.src = e.target?.result as string;
    };
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
};

const getGradingStatus = (observedValue: string | undefined, lowRange: number | undefined, highRange: number | undefined) => {
  if (!observedValue || observedValue.trim() === '') return '';
  const val = parseFloat(observedValue);
  if (isNaN(val)) return '';
  
  if (lowRange !== undefined && val < lowRange) return 'LOW';
  if (highRange !== undefined && val > highRange) return 'HIGH';
  if (lowRange !== undefined && highRange !== undefined) return 'OK';
  return '';
};

const inwardSchema = z.object({
  clientId: z.string().min(1, 'Client is required'),
  commodityId: z.string().min(1, 'Commodity is required'),
  warehouseId: z.string().min(1, 'Warehouse is required'),
  quantityMT: z.coerce.number().positive('Weight must be greater than 0'),
  bagsCount: z.coerce.number().positive('Bags count is required'),
  stackNo: z.string().optional(),
  lotNo: z.string().optional(),
  gatePass: z.string().optional(),
  vehicleNumber: z.string().optional(),
  transportationName: z.string().optional(),
  driverName: z.string().optional(),
  note: z.string().optional(),
  notes: z.string().optional(),
  inwardDate: z.string().min(1, 'Inward date is required'),
  outwardDate: z.string().min(1, 'Outward date is required'),
  isAssayingRequired: z.boolean().default(false),
  assayerId: z.string().optional(),
  assayingDate: z.string().optional(),
  assayingExpiryDate: z.string().optional(),
  marketValuePerMT: z.coerce.number().min(0, 'Cannot be negative').optional(),
  gradingResults: z.any().optional(),
  agentName: z.string().optional(),
  authorityPerson: z.string().optional(),
  variety: z.string().optional(),
  packagingMaterial: z.string().optional(),
  packagingSize: z.string().optional(),
  gslNo: z.string().optional(),
  rsnNo: z.string().optional(),
  weighbridgeNameAddress: z.string().optional(),
  inTime: z.string().optional(),
  outTime: z.string().optional(),
  transportCharges: z.coerce.number().min(0, 'Cannot be negative').optional(),
  grossWeight: z.coerce.number().optional(),
  tareWeight: z.coerce.number().optional(),
  netWeight: z.coerce.number().optional(),
  grossWeightDate: z.string().optional(),
  tareWeightDate: z.string().optional(),
  grossWeightImages: z.array(z.string()).optional(),
  tareWeightImages: z.array(z.string()).optional(),
  moisture: z.string().optional(),
  deliveryOrderNo: z.string().optional(),
  idProofNo: z.string().optional(),
}).refine((data) => {
  return new Date(data.outwardDate) > new Date(data.inwardDate);
}, {
  message: "Outward date must be after inward date",
  path: ["outwardDate"],
}).refine((data) => {
  if (data.isAssayingRequired && data.assayingDate && data.inwardDate) {
    // Strip time portions for fair date comparison
    const assaying = new Date(data.assayingDate).setHours(0,0,0,0);
    const inward = new Date(data.inwardDate).setHours(0,0,0,0);
    return assaying >= inward;
  }
  return true;
}, {
  message: "Assaying Date must be on or after the Inward Date",
  path: ["assayingDate"],
}).refine((data) => {
  if (data.isAssayingRequired && data.assayingDate && data.assayingExpiryDate) {
    return new Date(data.assayingExpiryDate) >= new Date(data.assayingDate);
  }
  return true;
}, {
  message: "Expiry Date must not be earlier than Assaying Date",
  path: ["assayingExpiryDate"],
});

type InwardFormValues = z.infer<typeof inwardSchema>;

interface InwardFormProps {
  clients: any[];
  commodities: any[];
  warehouses: any[];
  assayers?: any[];
  onSuccess?: () => void;
}

export default function InwardForm({ clients, commodities, warehouses, assayers = [], onSuccess }: InwardFormProps) {
  const { data: session } = useSession();
  const isAdmin = (session?.user as any)?.role === 'ADMIN';
  const [isPending, startTransition] = useTransition();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const idempotencyKeyRef = useRef<string>('inw_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9));
  const router = useRouter();
  const searchParams = useSearchParams();
  const [calculations, setCalculations] = useState<{
    days: number;
    rate: number;
    total: number;
  } | null>(null);

  const [showReceiptDetails, setShowReceiptDetails] = useState(false);
  const [showWeighmentDetails, setShowWeighmentDetails] = useState(true);
  const [grossImages, setGrossImages] = useState<string[]>([]);
  const [tareImages, setTareImages] = useState<string[]>([]);
  const [successReceiptData, setSuccessReceiptData] = useState<InwardReceiptDialogData | null>(null);
  const [showReceiptDialog, setShowReceiptDialog] = useState(false);

  // Use unique IDs for hydration safety
  const clientIdId = useId();
  const commodityIdId = useId();
  const warehouseIdId = useId();
  const weightId = useId();
  const bagsId = useId();
  const stackNoId = useId();
  const lotNoId = useId();
  const gatePassId = useId();
  const inwardDateId = useId();

  const {
    register,
    handleSubmit,
    control,
    setValue,
    formState: { errors },
    reset,
  } = useForm<InwardFormValues>({
    mode: 'onChange',
    resolver: zodResolver(inwardSchema) as Resolver<InwardFormValues>,
    defaultValues: {
      clientId: searchParams.get('clientId') || '',
      commodityId: searchParams.get('commodityId') || '',
      warehouseId: searchParams.get('warehouseId') || '',
      inwardDate: searchParams.get('date') || new Date().toISOString().split('T')[0],
      outwardDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
      quantityMT: undefined,
      bagsCount: undefined,
      stackNo: '',
      lotNo: '',
      gatePass: '',
      vehicleNumber: '',
      transportationName: '',
      driverName: '',
      transportCharges: undefined,
      note: '',
      notes: '',
      isAssayingRequired: false,
      assayerId: '',
      assayingDate: '',
      assayingExpiryDate: '',
      marketValuePerMT: undefined,
      gradingResults: [],
      agentName: 'SELF',
      authorityPerson: '',
      variety: '',
      packagingMaterial: '',
      packagingSize: '',
      gslNo: '',
      rsnNo: '',
      weighbridgeNameAddress: '',
      inTime: '',
      outTime: '',
      grossWeight: undefined,
      tareWeight: undefined,
      netWeight: undefined,
      grossWeightDate: '',
      tareWeightDate: '',
      grossWeightImages: [],
      tareWeightImages: [],
      moisture: '',
      deliveryOrderNo: '',
      idProofNo: '',
    },
  });

  const watchedValues = useWatch({ control });

  const selectedClient = clients.find(client => client._id?.toString() === watchedValues.clientId);
  const allowedCommodities = selectedClient?.commodityIds?.length
    ? commodities.filter(commodity => selectedClient.commodityIds?.includes(commodity._id?.toString?.() || commodity._id))
    : commodities;

  useEffect(() => {
    const availableWarehouses = warehouses.filter(
      (warehouse) => warehouse && warehouse._id && warehouse.name &&
        (warehouse.status === 'ACTIVE' || warehouse.status === 'FULL'),
    );
    if (availableWarehouses.length === 1 && !watchedValues.warehouseId) {
      setValue('warehouseId', String(availableWarehouses[0]._id), { shouldValidate: true });
    }
  }, [setValue, warehouses, watchedValues.warehouseId]);

  useEffect(() => {
    if (!watchedValues.clientId || !watchedValues.commodityId || !selectedClient?.commodityIds?.length) {
      return;
    }

    if (!selectedClient.commodityIds.includes(watchedValues.commodityId)) {
      setValue('commodityId', '');
    }
  }, [watchedValues.clientId, watchedValues.commodityId, selectedClient?.commodityIds, setValue]);

  useEffect(() => {
    if (watchedValues.commodityId) {
      const selectedCommodity = commodities.find(
        (c) => (c._id?.toString?.() || c._id) === watchedValues.commodityId
      );
      if (selectedCommodity) {
        setValue('variety', selectedCommodity.variety || '');
      }
    }
  }, [watchedValues.commodityId, commodities, setValue]);

  // Auto-calculate Net Weight (Gross - Tare)
  useEffect(() => {
    const gw = watchedValues.grossWeight;
    const tw = watchedValues.tareWeight;
    if (gw !== undefined && tw !== undefined && !isNaN(gw) && !isNaN(tw)) {
      setValue('netWeight', Math.max(0, gw - tw));
    }
  }, [watchedValues.grossWeight, watchedValues.tareWeight, setValue]);

  const handleImageUpload = async (type: 'gross' | 'tare', index: 0 | 1, file: File) => {
    try {
      const compressed = await compressImageFile(file);
      if (type === 'gross') {
        const next = [...grossImages];
        next[index] = compressed;
        setGrossImages(next);
        setValue('grossWeightImages', next);
      } else {
        const next = [...tareImages];
        next[index] = compressed;
        setTareImages(next);
        setValue('tareWeightImages', next);
      }
      toast.success(`${type === 'gross' ? '1st' : '2nd'} Weightment Image ${index + 1} uploaded`);
    } catch (err: any) {
      toast.error(err?.message || 'Error uploading image');
    }
  };

  const handleRemoveImage = (type: 'gross' | 'tare', index: 0 | 1) => {
    if (type === 'gross') {
      const next = [...grossImages];
      next[index] = '';
      setGrossImages(next);
      setValue('grossWeightImages', next.filter(Boolean));
    } else {
      const next = [...tareImages];
      next[index] = '';
      setTareImages(next);
      setValue('tareWeightImages', next.filter(Boolean));
    }
  };

  const reportUrl = React.useMemo(() => {
    const clientName = clients.find(c => c._id === watchedValues.clientId)?.name;
    const commodityName = commodities.find(c => c._id === watchedValues.commodityId)?.name;
    const warehouseName = warehouses.find(w => w._id === watchedValues.warehouseId)?.name;
    const date = watchedValues.inwardDate;

    if (!clientName || !commodityName || !warehouseName || !date) return null;

    const params = new URLSearchParams();
    params.set('direction', 'INWARD');
    params.set('clientName', clientName);
    params.set('commodity', commodityName);
    params.set('warehouse', warehouseName);
    params.set('startDate', date);
    params.set('endDate', date);

    return `/dashboard/reports?${params.toString()}`;
  }, [watchedValues.clientId, watchedValues.commodityId, watchedValues.warehouseId, watchedValues.inwardDate, clients, commodities, warehouses]);


  useEffect(() => {
    const { inwardDate, outwardDate, quantityMT, commodityId } = watchedValues;

    if (inwardDate && outwardDate && quantityMT && commodityId) {
      const start = parseISO(inwardDate);
      const end = parseISO(outwardDate);
      const days = Math.max(differenceInDays(end, start), 0);
      
      const commodity = commodities.find(c => c._id === commodityId);
      const ratePerDay = commodity?.ratePerMtPerDay || 0;
      
      const total = Number(quantityMT) * ratePerDay * days;
      
      setCalculations({
        days,
        rate: ratePerDay,
        total: Math.max(total, 0)
      });
    } else {
      setCalculations(null);
    }
  }, [watchedValues, commodities]);

  const onSubmit = async (data: InwardFormValues) => {
    // 1. Strict numeric validation before even trying to submit
    if (data.quantityMT <= 0 || data.bagsCount <= 0) {
      toast.error('Weight and Bags count must be greater than zero');
      return;
    }

    if (submittingRef.current || isSubmitting) return;
    submittingRef.current = true;
    setIsSubmitting(true);

    try {
      const submitPromise = processInward({
        clientId: data.clientId,
        commodityId: data.commodityId,
        warehouseId: data.warehouseId,
        quantityMT: data.quantityMT,
        bagsCount: data.bagsCount,
        stackNo: data.stackNo,
        lotNo: data.lotNo,
        gatePass: data.gatePass,
        vehicleNumber: data.vehicleNumber,
        transportationName: data.transportationName,
        driverName: data.driverName,
        transportCharges: data.transportCharges,
        note: (data.notes !== undefined && data.notes !== '') ? data.notes : (data.note || ''),
        notes: (data.notes !== undefined && data.notes !== '') ? data.notes : (data.note || ''),
        date: data.inwardDate, // ISO string
        outwardDate: data.outwardDate, // ISO string
        isAssayingRequired: data.isAssayingRequired,
        assayerId: data.assayerId || undefined,
        assayingDate: data.assayingDate || undefined,
        assayingExpiryDate: data.assayingExpiryDate || undefined,
        marketValuePerMT: data.marketValuePerMT,
        totalMarketValue: data.marketValuePerMT && data.quantityMT ? data.marketValuePerMT * data.quantityMT : 0,
        gradingResults: data.gradingResults,
        agentName: data.agentName,
        authorityPerson: data.authorityPerson,
        variety: data.variety,
        packagingMaterial: data.packagingMaterial,
        packagingSize: data.packagingSize,
        gslNo: data.gslNo,
        rsnNo: data.rsnNo,
        weighbridgeNameAddress: data.weighbridgeNameAddress,
        inTime: data.inTime,
        outTime: data.outTime,
        grossWeight: data.grossWeight,
        tareWeight: data.tareWeight,
        netWeight: data.netWeight,
        grossWeightDate: data.grossWeightDate || data.inwardDate,
        tareWeightDate: data.tareWeightDate || data.inwardDate,
        grossWeightImages: grossImages.filter(Boolean),
        tareWeightImages: tareImages.filter(Boolean),
        moisture: data.moisture,
        deliveryOrderNo: data.deliveryOrderNo,
        idProofNo: data.idProofNo,
        idempotencyKey: idempotencyKeyRef.current,
      });

      const timeoutPromise = new Promise<{ success: false; error: string }>((resolve) =>
        setTimeout(
          () => resolve({ success: false, error: 'Request timed out after 25 seconds. Please verify recent entries before retrying.' }),
          25000
        )
      );

      const res: any = await Promise.race([submitPromise, timeoutPromise]);

      if (res.success) {
        toast.success(res.isDuplicate ? 'Inward entry verified (duplicate prevented)' : 'Inward transaction recorded & receipts generated');

        const inwardId = res.data?._id || res.data?.id;
        if (inwardId) {
          setSuccessReceiptData({
            inwardId: inwardId.toString(),
            dailyReportSrNo: res.receipts?.dailyReportSrNo || res.data?.dailyReportSrNo || '001',
            gatePassNo: res.receipts?.gatePassNo || res.data?.gatePass || '001',
            clientName: clients.find(c => c._id?.toString() === data.clientId)?.name,
            commodityName: commodities.find(c => c._id?.toString() === data.commodityId)?.name,
            warehouseName: warehouses.find(w => w._id?.toString() === data.warehouseId)?.name,
            bagsCount: data.bagsCount,
            quantityMT: data.quantityMT,
            vehicleNumber: data.vehicleNumber,
            transportCharges: data.transportCharges,
            netWeight: data.netWeight,
          });
          setShowReceiptDialog(true);
        }

        // Generate a new idempotency key for the next inward entry
        idempotencyKeyRef.current = 'inw_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
        setCalculations(null); // Explicitly clear live charges display
        setGrossImages([]);
        setTareImages([]);

        reset({
          clientId: '',
          commodityId: '',
          warehouseId: '',
          inwardDate: new Date().toISOString().split('T')[0],
          outwardDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
          quantityMT: undefined,
          bagsCount: undefined,
          stackNo: '',
          lotNo: '',
          gatePass: '',
          vehicleNumber: '',
          transportationName: '',
          driverName: '',
          transportCharges: undefined,
          note: '',
          notes: '',
          isAssayingRequired: false,
          assayerId: '',
          assayingDate: '',
          assayingExpiryDate: '',
          marketValuePerMT: undefined,
          gradingResults: [],
          agentName: 'SELF',
          authorityPerson: '',
          variety: '',
          packagingMaterial: '',
          packagingSize: '',
          gslNo: '',
          rsnNo: '',
          weighbridgeNameAddress: '',
          inTime: '',
          outTime: '',
          grossWeight: undefined,
          tareWeight: undefined,
          netWeight: undefined,
          grossWeightDate: '',
          tareWeightDate: '',
          grossWeightImages: [],
          tareWeightImages: [],
          moisture: '',
          deliveryOrderNo: '',
          idProofNo: '',
        });

        startTransition(() => {
          router.refresh();
        });
        onSuccess?.();
      } else {
        toast.error(res.error || 'Failed to process inward');
      }
    } catch (err: any) {
      console.error('Submission Error:', err);
      toast.error('Submission Error: ' + (err?.message || 'Unexpected error occurred'));
    } finally {
      setIsSubmitting(false);
      submittingRef.current = false;
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
      <div className="bg-white p-6 border rounded-xl shadow-sm space-y-6">
        <div className="flex items-center gap-2 border-b pb-4">
            <Calendar className="h-5 w-5 text-indigo-600" />
            <h3 className="font-bold text-lg text-slate-900">New Inward Entry</h3>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-2">
            <label htmlFor={clientIdId} className="text-sm font-semibold text-slate-700">Client Name *</label>
            <Controller
              name="clientId"
              control={control}
              render={({ field }) => (
                <Select onValueChange={field.onChange} value={field.value}>
                  <SelectTrigger id={clientIdId} name="clientId" className={errors.clientId ? 'border-red-500' : ''}>
                    <SelectValue placeholder="Search Client..." />
                  </SelectTrigger>
                  <SelectContent>
                    {clients && clients.length > 0 ? (
                      clients.filter(c => c && c._id && c.name).map(c => <SelectItem key={c._id.toString()} value={c._id.toString()}>{getDropdownDisplayName(c, clients, isAdmin)}</SelectItem>)
                    ) : (
                      <SelectItem value="none" disabled>No clients available</SelectItem>
                    )}
                  </SelectContent>
                </Select>
              )}
            />
            {errors.clientId && <p className="text-xs text-red-500">{errors.clientId.message}</p>}
          </div>

          <div className="space-y-2">
            <label htmlFor={commodityIdId} className="text-sm font-semibold text-slate-700">Commodity *</label>
            <Controller
              name="commodityId"
              control={control}
              render={({ field }) => (
                <Select onValueChange={field.onChange} value={field.value}>
                  <SelectTrigger id={commodityIdId} name="commodityId" className={errors.commodityId ? 'border-red-500' : ''}>
                    <SelectValue placeholder="Search Commodity..." />
                  </SelectTrigger>
                  <SelectContent>
                    {allowedCommodities && allowedCommodities.length > 0 ? (
                      allowedCommodities.filter(c => c && c._id && c.name).map(c => (
                        <SelectItem key={c._id.toString()} value={c._id.toString()}>
                          {getDropdownDisplayName(c, allowedCommodities, isAdmin)}
                        </SelectItem>
                      ))
                    ) : (
                      <SelectItem value="none" disabled>No commodities available</SelectItem>
                    )}
                  </SelectContent>
                </Select>
              )}
            />
            {selectedClient?.commodityIds?.length ? (
              <p className="text-xs text-slate-500 mt-1">Showing commodities assigned to {selectedClient.name}.</p>
            ) : null}
            {errors.commodityId && <p className="text-xs text-red-500">{errors.commodityId.message}</p>}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-2">
            <label htmlFor={warehouseIdId} className="text-sm font-semibold text-slate-700">Warehouse Name *</label>
            <Controller
              name="warehouseId"
              control={control}
              render={({ field }) => (
                <Select onValueChange={field.onChange} value={field.value}>
                  <SelectTrigger id={warehouseIdId} name="warehouseId" className={errors.warehouseId ? 'border-red-500' : ''}>
                    <SelectValue placeholder="Select Warehouse..." />
                  </SelectTrigger>
                  <SelectContent>
                    {warehouses && warehouses.length > 0 ? (
                      warehouses
                        .filter(w => w && w._id && w.name && (w.status === 'ACTIVE' || w.status === 'FULL'))
                        .map(w => {
                          const availableCapacity = typeof w.totalCapacity === 'number' && typeof w.occupiedCapacity === 'number'
                            ? (w.status === 'FULL' ? 0 : w.totalCapacity - w.occupiedCapacity)
                            : undefined;

                          return (
                            <SelectItem key={w._id.toString()} value={w._id.toString()}>
                              {w.name}
                              {availableCapacity !== undefined ? ` (${availableCapacity} MT left)` : ''}
                            </SelectItem>
                          );
                        })
                    ) : (
                      <SelectItem value="none" disabled>No warehouses available</SelectItem>
                    )}
                  </SelectContent>
                </Select>
              )}
            />
            {errors.warehouseId && <p className="text-xs text-red-500">{errors.warehouseId.message}</p>}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <label htmlFor={weightId} className="text-sm font-semibold text-slate-700">Weight (MT) *</label>
              <Controller
                name="quantityMT"
                control={control}
                render={({ field }) => (
                  <Input 
                    id={weightId}
                    name="quantityMT"
                    type="number" 
                    step="0.01"
                    placeholder="0.00"
                    className={errors.quantityMT ? 'border-red-500' : ''}
                    value={field.value ?? ''}
                    onChange={(e) => field.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                  />
                )}
              />
              {errors.quantityMT && <p className="text-xs text-red-500">{errors.quantityMT.message}</p>}
            </div>
            <div className="space-y-2">
              <label htmlFor={bagsId} className="text-sm font-semibold text-slate-700">No. of Bags</label>
              <Controller
                name="bagsCount"
                control={control}
                render={({ field }) => (
                  <Input 
                    id={bagsId}
                    name="bagsCount"
                    type="number" 
                    placeholder="Enter number of bags"
                    className={errors.bagsCount ? 'border-red-500' : ''}
                    value={field.value ?? ''}
                    onChange={(e) => field.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                  />
                )}
              />
              {errors.bagsCount && <p className="text-xs text-red-500">{errors.bagsCount.message}</p>}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="space-y-2">
            <label htmlFor={stackNoId} className="text-sm font-semibold text-slate-700">Stack No</label>
            <Input 
              id={stackNoId}
              {...register('stackNo')}
              type="text" 
              placeholder="e.g., STK-001"
            />
            {errors.stackNo && <p className="text-xs text-red-500">{errors.stackNo.message}</p>}
          </div>
          <div className="space-y-2">
            <label htmlFor={lotNoId} className="text-sm font-semibold text-slate-700">Lot No</label>
            <Input 
              id={lotNoId}
              {...register('lotNo')}
              type="text" 
              placeholder="e.g., LOT-001"
            />
            {errors.lotNo && <p className="text-xs text-red-500">{errors.lotNo.message}</p>}
          </div>
          <div className="space-y-2">
            <label htmlFor={gatePassId} className="text-sm font-semibold text-slate-700">Gate Pass</label>
            <Input 
              id={gatePassId}
              {...register('gatePass')}
              type="text" 
              placeholder="e.g., GP-001"
            />
            {errors.gatePass && <p className="text-xs text-red-500">{errors.gatePass.message}</p>}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t pt-6">
          <div className="space-y-2">
            <label htmlFor="marketValuePerMT" className="text-sm font-semibold text-slate-700">Market Value per MT (₹)</label>
            <Controller
              name="marketValuePerMT"
              control={control}
              render={({ field }) => (
                <Input 
                  id="marketValuePerMT"
                  type="number"
                  step="0.01"
                  placeholder="0.00"
                  className={errors.marketValuePerMT ? 'border-red-500 bg-white' : 'bg-white'}
                  value={field.value ?? ''}
                  onChange={(e) => field.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                />
              )}
            />
            {errors.marketValuePerMT && <p className="text-xs text-red-500">{errors.marketValuePerMT.message}</p>}
          </div>
          <div className="space-y-2">
            <label className="text-sm font-semibold text-slate-700">Total Market Value</label>
            <div className="h-10 px-3 py-2 bg-slate-100 border border-slate-200 rounded-md text-slate-700 flex items-center font-medium">
              {watchedValues.quantityMT && watchedValues.marketValuePerMT 
                ? new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(watchedValues.quantityMT * watchedValues.marketValuePerMT)
                : '₹0.00'
              }
            </div>
          </div>
        </div>


        <div className="border-t pt-6 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="text-sm font-bold text-slate-900">Assaying & Grading</h4>
              <p className="text-xs text-slate-500">Record quality parameters for this inward stock</p>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-sm font-medium text-slate-700">Assaying Required?</span>
              <Controller
                name="isAssayingRequired"
                control={control}
                render={({ field }) => (
                  <div className="flex gap-4">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input 
                        type="radio" 
                        name="assayingRequired" 
                        checked={field.value === true} 
                        onChange={() => field.onChange(true)} 
                        className="text-indigo-600 focus:ring-indigo-500"
                      />
                      <span className="text-sm text-slate-700">Yes</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input 
                        type="radio" 
                        name="assayingRequired" 
                        checked={field.value === false} 
                        onChange={() => {
                          field.onChange(false);
                          // Clear values when changing to No to ensure validation passes and old values aren't submitted
                          setValue('assayerId', '');
                          setValue('assayingDate', '');
                          setValue('assayingExpiryDate', '');
                          setValue('gradingResults', []);
                        }} 
                        className="text-indigo-600 focus:ring-indigo-500"
                      />
                      <span className="text-sm text-slate-700">No</span>
                    </label>
                  </div>
                )}
              />

            </div>
          </div>

          {watchedValues.isAssayingRequired && (
            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-4">
              <div className="space-y-2">
                <label className="text-sm font-semibold text-slate-700">Select Assayer *</label>
                <Controller
                  name="assayerId"
                  control={control}
                  render={({ field }) => (
                    <Select onValueChange={field.onChange} value={field.value}>
                      <SelectTrigger className="bg-white">
                        <SelectValue placeholder="Choose an active assayer..." />
                      </SelectTrigger>
                      <SelectContent>
                        {assayers && assayers.length > 0 ? (
                          assayers.filter(a => a.status === 'Active').map(a => (
                            <SelectItem key={a._id.toString()} value={a._id.toString()}>
                              {a.name} ({a.licenceNumber})
                            </SelectItem>
                          ))
                        ) : (
                          <SelectItem value="none" disabled>No active assayers found</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                  )}
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label htmlFor="assayingDate" className="text-sm font-semibold text-slate-700">Assaying Date</label>
                  <Input 
                    id="assayingDate"
                    type="date"
                    className={errors.assayingDate ? 'border-red-500 bg-white' : 'bg-white'}
                    {...register('assayingDate')}
                  />
                  {errors.assayingDate && <p className="text-xs text-red-500">{errors.assayingDate.message}</p>}
                </div>
                <div className="space-y-2">
                  <label htmlFor="assayingExpiryDate" className="text-sm font-semibold text-slate-700">Expiry Date</label>
                  <Input 
                    id="assayingExpiryDate"
                    type="date"
                    className={errors.assayingExpiryDate ? 'border-red-500 bg-white' : 'bg-white'}
                    {...register('assayingExpiryDate')}
                  />
                  {errors.assayingExpiryDate && <p className="text-xs text-red-500">{errors.assayingExpiryDate.message}</p>}
                </div>
              </div>


              {watchedValues.commodityId && commodities.find(c => c._id === watchedValues.commodityId)?.gradingParameters?.length > 0 ? (
                <div className="space-y-3 pt-2">
                  <label className="text-sm font-semibold text-slate-700">Grading Results</label>
                  <div className="grid grid-cols-1 gap-3">
                    {commodities.find(c => c._id === watchedValues.commodityId).gradingParameters.map((param: any, idx: number) => (
                      <div key={idx} className="flex flex-col md:flex-row md:items-center gap-3 bg-white p-3 rounded-lg border border-slate-200">
                        <div className="flex-1">
                          <span className="font-semibold text-sm text-slate-800 block">{param.name}</span>
                          <span className="text-xs text-slate-500">
                            {param.remarks ? `Std: ${param.remarks}` : ''}
                            {param.lowRange !== undefined && param.highRange !== undefined ? ` | Range: ${param.lowRange} - ${param.highRange}` : ''}
                          </span>
                        </div>
                        <div className="w-full md:w-1/3 flex items-center gap-2">
                          <Controller
                            name={`gradingResults.${idx}.observedValue`}
                            control={control}
                            render={({ field }) => (
                              <Input 
                                placeholder="Observed Value" 
                                value={field.value || ''}
                                onChange={e => {
                                  field.onChange(e.target.value);
                                  setValue(`gradingResults.${idx}.parameterName`, param.name);
                                  const status = getGradingStatus(e.target.value, param.lowRange, param.highRange);
                                  setValue(`gradingResults.${idx}.status`, status || '');
                                }}
                              />
                            )}
                          />
                          {(() => {
                            const currentVal = watchedValues.gradingResults?.[idx]?.observedValue;
                            const status = getGradingStatus(currentVal, param.lowRange, param.highRange);
                            if (!status) return null;
                            
                            let colorClass = "bg-slate-100 text-slate-800 border-slate-200";
                            if (status === 'OK') colorClass = "bg-emerald-50 text-emerald-700 border-emerald-200";
                            else if (status === 'LOW' || status === 'HIGH') colorClass = "bg-red-50 text-red-700 border-red-200";
                            
                            return (
                              <div className={`px-3 py-2 rounded-md border text-xs font-bold w-16 text-center ${colorClass}`}>
                                {status}
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="pt-2">
                  <p className="text-sm text-amber-600 bg-amber-50 p-3 rounded-lg border border-amber-200">
                    No grading parameters defined for the selected commodity. You can add them in Commodity Master.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-6 border-t pt-6">
          <div className="space-y-2">
            <label htmlFor="vehicleNumber" className="text-sm font-semibold text-slate-700">Vehicle Number</label>
            <Input 
              id="vehicleNumber"
              {...register('vehicleNumber')}
              type="text" 
              placeholder="e.g., MH 12 AB 1234"
            />
          </div>
          <div className="space-y-2">
            <label htmlFor="transportationName" className="text-sm font-semibold text-slate-700">Transportation Name</label>
            <Input 
              id="transportationName"
              {...register('transportationName')}
              type="text" 
              placeholder="e.g., Fast Freight Inc."
            />
          </div>
          <div className="space-y-2">
            <label htmlFor="driverName" className="text-sm font-semibold text-slate-700">Driver Name / Number</label>
            <Input 
              id="driverName"
              {...register('driverName')}
              type="text" 
              placeholder="e.g., John Doe - 9876543210"
            />
          </div>
          <div className="space-y-2">
            <label htmlFor="transportCharges" className="text-sm font-semibold text-slate-700">Transport Charges (₹)</label>
            <Controller
              name="transportCharges"
              control={control}
              render={({ field }) => (
                <Input 
                  id="transportCharges"
                  type="number" 
                  step="0.01"
                  min="0"
                  placeholder="0.00"
                  value={field.value ?? ''}
                  onChange={(e) => field.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                />
              )}
            />
          </div>
        </div>

        {/* Collapsible Weighment & Weight Slip Section */}
        <div className="border-t pt-4">
          <button
            type="button"
            className="flex items-center justify-between w-full py-2 text-left group"
            onClick={() => setShowWeighmentDetails(!showWeighmentDetails)}
          >
            <div className="flex items-center gap-2">
              <Scale className="w-4 h-4 text-emerald-600" />
              <div>
                <span className="text-sm font-bold text-slate-900 group-hover:text-emerald-600 transition-colors">
                  Weighment Slip Details &amp; Images (Optional)
                </span>
                <span className="text-xs text-slate-500 ml-2">
                  1st &amp; 2nd weighment truck weights, dates, and exactly 2 scale photos each
                </span>
              </div>
            </div>
            {showWeighmentDetails ? (
              <ChevronUp className="w-4 h-4 text-slate-400 group-hover:text-slate-600" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-400 group-hover:text-slate-600" />
            )}
          </button>

          {showWeighmentDetails && (
            <div className="mt-4 p-5 bg-slate-50 border border-slate-200 rounded-xl space-y-5">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* 1st Weightment (Gross Truck Weight) */}
                <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm space-y-4">
                  <div className="flex items-center justify-between border-b pb-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 text-xs font-bold">1</span>
                      <h5 className="font-bold text-sm text-slate-900">1st Weightment (Gross Weight)</h5>
                    </div>
                    <span className="text-xs font-semibold text-slate-500">Gross Truck Weight</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label htmlFor="grossWeight" className="text-xs font-semibold text-slate-700">Gross Weight (KG)</label>
                      <Controller
                        name="grossWeight"
                        control={control}
                        render={({ field }) => (
                          <Input 
                            id="grossWeight"
                            type="number"
                            placeholder="e.g., 26955"
                            className="bg-white text-xs h-9"
                            value={field.value ?? ''}
                            onChange={(e) => field.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                          />
                        )}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor="grossWeightDate" className="text-xs font-semibold text-slate-700">1st Weightment Date</label>
                      <Input 
                        id="grossWeightDate"
                        type="date"
                        className="bg-white text-xs h-9"
                        {...register('grossWeightDate')}
                      />
                    </div>
                  </div>

                  {/* Exactly 2 Gross Weight Images */}
                  <div className="space-y-2">
                    <span className="text-xs font-semibold text-slate-700 block">Gross Weight Photos (2 Images)</span>
                    <div className="grid grid-cols-2 gap-3">
                      {[0, 1].map((idx) => {
                        const img = grossImages[idx];
                        return (
                          <div key={idx} className="relative">
                            {img ? (
                              <div className="relative group rounded-lg overflow-hidden border border-slate-200 bg-slate-100 h-24 flex items-center justify-center">
                                <img src={img} alt={`Gross ${idx + 1}`} className="w-full h-full object-cover" />
                                <button
                                  type="button"
                                  onClick={() => handleRemoveImage('gross', idx as 0 | 1)}
                                  className="absolute top-1 right-1 p-1 bg-red-600 text-white rounded-full opacity-90 hover:opacity-100 transition-opacity"
                                  title="Remove image"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                                <span className="absolute bottom-1 left-1 bg-slate-900/80 text-white text-[9px] font-bold px-1.5 py-0.5 rounded">
                                  Image {idx + 1}
                                </span>
                              </div>
                            ) : (
                              <label className="border-2 border-dashed border-slate-300 hover:border-emerald-500 rounded-lg h-24 flex flex-col items-center justify-center cursor-pointer bg-white hover:bg-emerald-50/40 transition-colors p-2 text-center">
                                <Camera className="w-5 h-5 text-slate-400 mb-1" />
                                <span className="text-[11px] font-bold text-slate-700">Upload Image {idx + 1}</span>
                                <span className="text-[9px] text-slate-400">Scale photo</span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  className="hidden"
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    if (file) handleImageUpload('gross', idx as 0 | 1, file);
                                  }}
                                />
                              </label>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* 2nd Weightment (Tare Truck Weight) */}
                <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm space-y-4">
                  <div className="flex items-center justify-between border-b pb-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-100 text-slate-700 text-xs font-bold">2</span>
                      <h5 className="font-bold text-sm text-slate-900">2nd Weightment (Tare Weight)</h5>
                    </div>
                    <span className="text-xs font-semibold text-slate-500">Tare Truck Weight</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label htmlFor="tareWeight" className="text-xs font-semibold text-slate-700">Tare Weight (KG)</label>
                      <Controller
                        name="tareWeight"
                        control={control}
                        render={({ field }) => (
                          <Input 
                            id="tareWeight"
                            type="number"
                            placeholder="e.g., 7480"
                            className="bg-white text-xs h-9"
                            value={field.value ?? ''}
                            onChange={(e) => field.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                          />
                        )}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor="tareWeightDate" className="text-xs font-semibold text-slate-700">2nd Weightment Date</label>
                      <Input 
                        id="tareWeightDate"
                        type="date"
                        className="bg-white text-xs h-9"
                        {...register('tareWeightDate')}
                      />
                    </div>
                  </div>

                  {/* Exactly 2 Tare Weight Images */}
                  <div className="space-y-2">
                    <span className="text-xs font-semibold text-slate-700 block">Tare Weight Photos (2 Images)</span>
                    <div className="grid grid-cols-2 gap-3">
                      {[0, 1].map((idx) => {
                        const img = tareImages[idx];
                        return (
                          <div key={idx} className="relative">
                            {img ? (
                              <div className="relative group rounded-lg overflow-hidden border border-slate-200 bg-slate-100 h-24 flex items-center justify-center">
                                <img src={img} alt={`Tare ${idx + 1}`} className="w-full h-full object-cover" />
                                <button
                                  type="button"
                                  onClick={() => handleRemoveImage('tare', idx as 0 | 1)}
                                  className="absolute top-1 right-1 p-1 bg-red-600 text-white rounded-full opacity-90 hover:opacity-100 transition-opacity"
                                  title="Remove image"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                                <span className="absolute bottom-1 left-1 bg-slate-900/80 text-white text-[9px] font-bold px-1.5 py-0.5 rounded">
                                  Image {idx + 1}
                                </span>
                              </div>
                            ) : (
                              <label className="border-2 border-dashed border-slate-300 hover:border-emerald-500 rounded-lg h-24 flex flex-col items-center justify-center cursor-pointer bg-white hover:bg-emerald-50/40 transition-colors p-2 text-center">
                                <Camera className="w-5 h-5 text-slate-400 mb-1" />
                                <span className="text-[11px] font-bold text-slate-700">Upload Image {idx + 1}</span>
                                <span className="text-[9px] text-slate-400">Scale photo</span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  className="hidden"
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    if (file) handleImageUpload('tare', idx as 0 | 1, file);
                                  }}
                                />
                              </label>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* Net Weight Auto-Calculated Banner */}
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <span className="text-xs font-black text-emerald-900 uppercase tracking-wider block">
                    Calculated Net Weight (Gross − Tare)
                  </span>
                  <span className="text-xs text-emerald-700">
                    {watchedValues.grossWeight && watchedValues.tareWeight
                      ? `${watchedValues.grossWeight} KG − ${watchedValues.tareWeight} KG`
                      : 'Automatically calculated when Gross Weight and Tare Weight are entered.'}
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-2xl font-black text-emerald-800 block">
                    {watchedValues.grossWeight && watchedValues.tareWeight
                      ? `${Math.max(0, watchedValues.grossWeight - watchedValues.tareWeight).toLocaleString('en-IN')} KG`
                      : '0 KG'}
                  </span>
                  {watchedValues.grossWeight && watchedValues.tareWeight ? (
                    <span className="text-xs font-bold text-emerald-600">
                      ({(Math.max(0, watchedValues.grossWeight - watchedValues.tareWeight) / 1000).toFixed(2)} MT)
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Collapsible Receipt Details Section */}
        <div className="border-t pt-4">
          <button
            type="button"
            className="flex items-center justify-between w-full py-2 text-left group"
            onClick={() => setShowReceiptDetails(!showReceiptDetails)}
          >
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-indigo-600" />
              <div>
                <span className="text-sm font-bold text-slate-900 group-hover:text-indigo-600 transition-colors">
                  Receipt &amp; Gate Pass Details (Optional)
                </span>
                <span className="text-xs text-slate-500 ml-2">
                  Add weighbridge, packaging, timings, and ID proof to appear on receipts
                </span>
              </div>
            </div>
            {showReceiptDetails ? (
              <ChevronUp className="w-4 h-4 text-slate-400 group-hover:text-slate-600" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-400 group-hover:text-slate-600" />
            )}
          </button>

          {showReceiptDetails && (
            <div className="mt-4 p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="agentName" className="text-xs font-semibold text-slate-700">Agent Name</label>
                  <Input 
                    id="agentName"
                    {...register('agentName')}
                    placeholder="e.g., SELF"
                    className="bg-white text-xs h-9"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="authorityPerson" className="text-xs font-semibold text-slate-700">Authority Person</label>
                  <Input 
                    id="authorityPerson"
                    {...register('authorityPerson')}
                    placeholder="e.g., Ashwinbhai"
                    className="bg-white text-xs h-9"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="variety" className="text-xs font-semibold text-slate-700">Variety</label>
                  <Input 
                    id="variety"
                    {...register('variety')}
                    placeholder="e.g., Lokwan"
                    className="bg-white text-xs h-9"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="packagingMaterial" className="text-xs font-semibold text-slate-700">Packaging Material</label>
                  <Input 
                    id="packagingMaterial"
                    {...register('packagingMaterial')}
                    placeholder="e.g., PP Bag, Jute Bag"
                    className="bg-white text-xs h-9"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="packagingSize" className="text-xs font-semibold text-slate-700">Packaging Size</label>
                  <Input 
                    id="packagingSize"
                    {...register('packagingSize')}
                    placeholder="e.g., 50 kg"
                    className="bg-white text-xs h-9"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="inTime" className="text-xs font-semibold text-slate-700">In Time</label>
                  <Input 
                    id="inTime"
                    {...register('inTime')}
                    placeholder="e.g., 1:56 PM"
                    className="bg-white text-xs h-9"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="outTime" className="text-xs font-semibold text-slate-700">Out Time</label>
                  <Input 
                    id="outTime"
                    {...register('outTime')}
                    placeholder="e.g., 4:56 PM"
                    className="bg-white text-xs h-9"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="moisture" className="text-xs font-semibold text-slate-700">Moisture (%)</label>
                  <Input 
                    id="moisture"
                    {...register('moisture')}
                    placeholder="e.g., 11.2%"
                    className="bg-white text-xs h-9"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="gslNo" className="text-xs font-semibold text-slate-700">GSL Number</label>
                  <Input 
                    id="gslNo"
                    {...register('gslNo')}
                    placeholder="e.g., 51211"
                    className="bg-white text-xs h-9"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="rsnNo" className="text-xs font-semibold text-slate-700">RSN / RST Number</label>
                  <Input 
                    id="rsnNo"
                    {...register('rsnNo')}
                    placeholder="e.g., 13082"
                    className="bg-white text-xs h-9"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="idProofNo" className="text-xs font-semibold text-slate-700">ID Proof Number / Mobile</label>
                  <Input 
                    id="idProofNo"
                    {...register('idProofNo')}
                    placeholder="e.g., 9638253590"
                    className="bg-white text-xs h-9"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="weighbridgeNameAddress" className="text-xs font-semibold text-slate-700">Weighbridge Name / Address</label>
                  <Input 
                    id="weighbridgeNameAddress"
                    {...register('weighbridgeNameAddress')}
                    placeholder="e.g., Aum Shiv W/B, Gondal"
                    className="bg-white text-xs h-9"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="deliveryOrderNo" className="text-xs font-semibold text-slate-700">Delivery Order No. &amp; Date</label>
                  <Input 
                    id="deliveryOrderNo"
                    {...register('deliveryOrderNo')}
                    placeholder="e.g., DO-1002 / 16-03-2026"
                    className="bg-white text-xs h-9"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t pt-6">
            <div className="space-y-2">
                <label htmlFor="notes" className="text-sm font-semibold text-slate-700">Notes</label>
                <textarea 
                    id="notes"
                    {...register('notes')}
                    onChange={(e) => {
                      register('notes').onChange(e);
                      setValue('note', e.target.value);
                    }}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 min-h-[40px]"
                    placeholder="Enter notes"
                />
            </div>
            <div className="space-y-2">
                <label htmlFor={inwardDateId} className="text-sm font-semibold text-slate-700">Inward Date *</label>
                <Input 
                    id={inwardDateId}
                    {...register('inwardDate')}
                    type="date" 
                />
            </div>
        </div>

        <Button type="submit" className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold h-12" disabled={isSubmitting || isPending}>
          {isSubmitting ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Finalizing Entry...</> : 'Confirm Inward Entry'}
        </Button>
      </div>

      <AnimatePresence>
        {calculations && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            className="bg-indigo-900 text-white p-6 rounded-xl shadow-lg relative overflow-hidden"
          >
            <div className="absolute right-0 top-0 opacity-10">
                <Calculator size={120} />
            </div>
            
            <div className="relative z-10">
                <h4 className="flex items-center gap-2 text-indigo-200 text-sm font-bold uppercase tracking-wider mb-4">
                    <Info size={16} /> Live Financial Summary
                </h4>
                
                <div className="grid grid-cols-2 md:grid-cols-4 gap-6 items-end">
                    <div>
                        <p className="text-indigo-300 text-xs font-medium mb-1">Total Duration</p>
                        <p className="text-2xl font-black">{calculations.days} <span className="text-sm font-normal text-indigo-200">Days</span></p>
                    </div>
                    <div>
                        <p className="text-indigo-300 text-xs font-medium mb-1">Applied Rate</p>
                        <p className="text-2xl font-black">₹{calculations.rate}<span className="text-sm font-normal text-indigo-200">/MT/Day</span></p>
                    </div>
                    <div className="col-span-2 text-right">
                        <p className="text-indigo-300 text-xs font-medium mb-1">Estimated Storage Charges</p>
                        <p className="text-4xl font-black text-emerald-400">
                            ₹{calculations.total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </p>
                    </div>
                </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <InwardReceiptSuccessDialog
        isOpen={showReceiptDialog}
        onClose={() => setShowReceiptDialog(false)}
        data={successReceiptData}
      />
    </form>
  );
}
