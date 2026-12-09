'use server';

import connectToDatabase from '@/lib/mongoose';
import ColdOutward from '@/lib/models/ColdOutward';
import ColdInward from '@/lib/models/ColdInward';
import ColdTransfer from '@/lib/models/ColdTransfer';
import ColdCommodity from '@/lib/models/ColdCommodity';
import ColdWarehouse from '@/lib/models/ColdWarehouse';
import Client from '@/lib/models/Client';
import ColdStorageOfflineDraft from '@/lib/models/ColdStorageOfflineDraft';
import ColdStorageOfflineDraftSyncState from '@/lib/models/ColdStorageOfflineDraftSyncState';
import { generateReceiptNumber } from '@/lib/receipt-generator';
import { revalidatePath } from 'next/cache';
import { hasPermission } from '@/lib/permissions';
import { appendOwnership, getTenantFilter, requireSession, getWarehouseFilter } from '@/lib/ownership';
import mongoose from 'mongoose';
import {
  isSameColdStack,
  calculateRemainingInwardStock,
} from '@/lib/utils/cold-naming';
import { calculatePerMonthRent, calculateDailyRateRent } from '@/lib/utils/cold-rent-calculator';
import { calculateStorageCharge, validateQuantityAndPricing } from '@/lib/utils/cold-unit-conversion';
import { logColdActivity } from '@/lib/cold-logger';

export async function getColdOutwards(limit: number = 250) {
  await connectToDatabase();
  const session = await requireSession();
  
  let query = ColdOutward.find({ ...getTenantFilter(session), ...getWarehouseFilter(session) })
    .populate('clientId', 'name')
    .populate('commodityId', 'name type unit siUnit priceCalculationBasedOn')
    .populate('warehouseId', 'name warehouseId')
    .populate('carryOverClientId', 'name')
    .populate('inwardId', 'lotNo receiptNumber marko farmerName farmerId')
    .sort({ date: -1, createdAt: -1 });

  if (limit > 0) {
    query = query.limit(limit);
  }

  const outwards = await query.lean();
  const rawOutwards = JSON.parse(JSON.stringify(outwards));

  // Resolve transfers for any inwardId missing lotNo
  const missingLotInwardIds = rawOutwards
    .filter((o: any) => o.inwardId && !o.inwardId.lotNo && !o.lotNo)
    .map((o: any) => o.inwardId._id || o.inwardId);

  if (missingLotInwardIds.length > 0) {
    const transfers = await ColdTransfer.find({ newInwardId: { $in: missingLotInwardIds } })
      .populate('originalInwardId', 'lotNo receiptNumber marko farmerName farmerId')
      .lean();
    
    const transferMap = new Map();
    transfers.forEach((tr: any) => {
      if (tr.newInwardId && tr.originalInwardId) {
        transferMap.set(tr.newInwardId.toString(), tr.originalInwardId);
      }
    });

    rawOutwards.forEach((o: any) => {
      const inwId = (o.inwardId?._id || o.inwardId)?.toString();
      if (inwId && transferMap.has(inwId)) {
        const orig = transferMap.get(inwId);
        if (typeof o.inwardId === 'object' && o.inwardId !== null) {
          o.inwardId.lotNo = o.inwardId.lotNo || orig.lotNo;
        } else {
          o.lotNo = o.lotNo || orig.lotNo;
        }
      }
    });
  }

  rawOutwards.forEach((o: any) => {
    if (!o.lotNo && o.inwardId?.lotNo) {
      o.lotNo = o.inwardId.lotNo;
    }
  });

  const groups: any[] = [];
  
  for (const out of rawOutwards) {
    let existingGroup = null;
    
    if (out.batchId) {
      existingGroup = groups.find(g => g.batchId === out.batchId);
    } else {
      const outTime = new Date(out.createdAt).getTime();
      existingGroup = groups.find(g => {
        if (g.batchId) return false;
        
        const gClientId = g.clientId?._id?.toString() || g.clientId?.toString();
        const oClientId = out.clientId?._id?.toString() || out.clientId?.toString();
        if (gClientId !== oClientId) return false;
        
        const gTime = new Date(g.createdAt).getTime();
        return Math.abs(gTime - outTime) <= 60000;
      });
    }

    if (existingGroup) {
      existingGroup.items.push(out);
      existingGroup.quantityKg += out.quantityKg;
      existingGroup.bagsCount += out.bagsCount;
      existingGroup.isBatch = true;
    } else {
      groups.push({
        ...out,
        items: [out],
        quantityKg: out.quantityKg,
        bagsCount: out.bagsCount,
        isBatch: !!out.batchId
      });
    }
  }
    
  return groups;
}

export async function getStackAvailableClientStock(
  clientId: string,
  commodityId: string,
  warehouseId: string,
  chamberName: string,
  floorNo: number,
  stackNo: number
) {
  await connectToDatabase();
  const session = await requireSession();

  const warehouse = await connectToDatabase().then(() => mongoose.model('ColdWarehouse').findOne({ _id: warehouseId, ...getTenantFilter(session) }));
  const chamber = warehouse?.chambers.find((c: any) => c.name === chamberName || c.chamberNo === parseInt(chamberName));

  const matchCriteria = {
    $and: [
      { clientId: new mongoose.Types.ObjectId(clientId) },
      { commodityId: new mongoose.Types.ObjectId(commodityId) },
      { warehouseId: new mongoose.Types.ObjectId(warehouseId) },
      { 
        $or: [
          { chamberName: chamberName },
          ...(chamber?.chamberNo ? [{ chamberNo: chamber.chamberNo }] : [])
        ]
      },
      { floorNo },
      { stackNo },
      getTenantFilter(session)
    ]
  };

  const inwardMatchCriteria = {
    $and: [
      { clientId: new mongoose.Types.ObjectId(clientId) },
      { commodityId: new mongoose.Types.ObjectId(commodityId) },
      { warehouseId: new mongoose.Types.ObjectId(warehouseId) },
      { 
        $or: [
          { 'stackAllocations.chamberName': chamberName },
          ...(chamber?.chamberNo ? [{ 'stackAllocations.chamberNo': chamber.chamberNo }] : [])
        ]
      },
      { 'stackAllocations.floorNo': floorNo },
      { 'stackAllocations.stackNo': stackNo },
      getTenantFilter(session)
    ]
  };

  const inwards = await ColdInward.aggregate([
    { $unwind: '$stackAllocations' },
    { $match: inwardMatchCriteria },
    { $group: { _id: null, totalInward: { $sum: '$stackAllocations.allocatedWeight' } } }
  ]);
  const totalInward = inwards.length > 0 ? inwards[0].totalInward : 0;

  const outwards = await ColdOutward.aggregate([
    { $match: matchCriteria },
    { $group: { _id: null, totalOutward: { $sum: '$quantityKg' } } }
  ]);
  const totalOutward = outwards.length > 0 ? outwards[0].totalOutward : 0;

  const availableStock = Math.max(0, totalInward - totalOutward);
  
  return { availableStock, totalInward, totalOutward };
}

export async function getAvailableInwardsForClient(clientId: string, isWarehouse: boolean = false) {
  await connectToDatabase();
  const session = await requireSession();
  const tenantFilter = getTenantFilter(session);
  ColdCommodity.init();
  ColdWarehouse.init();
  Client.init();

  const clientObjectId = new mongoose.Types.ObjectId(clientId);
  const inwardMatch = isWarehouse
    ? { warehouseId: clientObjectId, ...tenantFilter }
    : { clientId: clientObjectId, ...tenantFilter };

  const inwards = await ColdInward.find(inwardMatch)
    .populate('commodityId', 'name type unit siUnit priceCalculationBasedOn')
    .populate('warehouseId')
    .sort({ date: -1, createdAt: -1 })
    .lean();

  if (!inwards || inwards.length === 0) {
    return [];
  }

  const inwardIds = inwards.map((i: any) => i._id);
  const Pledge = mongoose.models.Pledge || (await import('@/lib/models/Pledge')).default;

  const [outwards, transfers, activePledges] = await Promise.all([
    ColdOutward.find({
      inwardId: { $in: inwardIds },
      remarks: { $nin: ['Ownership Transfer Out', 'Ownership Transfer Purchase'] },
      ...tenantFilter,
    }).lean(),
    ColdTransfer.find({
      $or: [
        { originalInwardId: { $in: inwardIds }, transferType: { $ne: 'Purchase' } },
        { newInwardId: { $in: inwardIds }, toClientId: clientObjectId },
      ],
      ...tenantFilter,
    })
      .populate('originalInwardId', 'receiptNumber lotNo')
      .lean(),
    Pledge.aggregate([
      { $match: { clientId: clientObjectId, status: 'ACTIVE' } },
      { $unwind: '$items' },
      { $match: { 'items.storageType': 'COLD', 'items.inwardId': { $in: inwardIds } } },
      { $group: { _id: '$items.inwardId', totalPledged: { $sum: '$items.pledgedQuantity' } } },
    ]),
  ]);

  const outwardsByInward = new Map<string, any[]>();
  outwards.forEach((o: any) => {
    if (!o.inwardId) return;
    const key = o.inwardId.toString();
    if (!outwardsByInward.has(key)) outwardsByInward.set(key, []);
    outwardsByInward.get(key)!.push(o);
  });

  const selfTransfersByInward = new Map<string, any[]>();
  const inwardMetadataMap = new Map<string, { receiptNumber?: string; lotNo?: string }>();

  transfers.forEach((t: any) => {
    if (t.originalInwardId?._id && t.transferType !== 'Purchase') {
      const origId = t.originalInwardId._id.toString();
      if (!selfTransfersByInward.has(origId)) selfTransfersByInward.set(origId, []);
      selfTransfersByInward.get(origId)!.push(t);
    }

    if (t.toClientId?.toString() === clientId && t.newInwardId && t.originalInwardId) {
      inwardMetadataMap.set(t.newInwardId.toString(), {
        receiptNumber: t.originalInwardId.receiptNumber,
        lotNo: t.originalInwardId.lotNo,
      });
    }
  });

  const pledgeMap = new Map<string, number>();
  activePledges.forEach((p: any) => pledgeMap.set(p._id.toString(), p.totalPledged));

  const availableInwards = inwards
    .map((inward: any) => {
      if (!inward.stackAllocations) return null;

      const invId = inward._id.toString();
      const rawOutwards = outwardsByInward.get(invId) || [];
      const relevantOutwards =
        inward.stockType === 'Both'
          ? rawOutwards.filter((o: any) =>
              isWarehouse ? o.clientModel === 'ColdWarehouse' : o.clientModel !== 'ColdWarehouse'
            )
          : rawOutwards;

      const selfTransfers = selfTransfersByInward.get(invId) || [];
      const pledgedQty = pledgeMap.get(invId) || 0;

      const calc = calculateRemainingInwardStock(inward, relevantOutwards, selfTransfers, {
        isWarehouse,
        pledgedQty,
      });

      if (calc.availableQty > 0) {
        const metadata = inwardMetadataMap.get(invId);
        return {
          ...inward,
          uniqueKey: invId,
          availableQty: calc.availableQty,
          availableBags: calc.availableBags,
          remainingQuantityKg: calc.physicalRemainingKg,
          remainingBagsCount: calc.physicalRemainingBags,
          remainingJin: calc.remainingJin,
          remainingMixed: calc.remainingMixed,
          pledgedQuantity: pledgedQty,
          availableAllocations: calc.availableAllocations,
          receiptNumber: metadata?.receiptNumber || inward.receiptNumber,
          lotNo: metadata?.lotNo || inward.lotNo,
        };
      }

      return null;
    })
    .filter(Boolean);

  return JSON.parse(JSON.stringify(availableInwards));
}

async function validateAndDeductInwardStock(
  inwardId: string,
  params: {
    quantityKg: number;
    bagsCount: number;
    chamberName?: string;
    chamberNo?: number;
    floorName?: string;
    floorNo?: number;
    stackName?: string;
    stackNo?: number;
    clientModel?: string;
  },
  tenantFilter: any
): Promise<{ success: true; inward: any } | { success: false; error: string }> {
  const inward: any = await ColdInward.findById(inwardId);
  if (!inward) {
    return { success: false, error: 'Cannot create outward: Inward not found.' };
  }

  const outwardQuantityKg = Number(params.quantityKg) || 0;
  const outwardBagsCount = Number(params.bagsCount) || 0;

  if (outwardQuantityKg <= 0 || isNaN(outwardQuantityKg)) {
    return { success: false, error: 'Cannot create outward: Outward quantity must be a valid number greater than 0.' };
  }

  if (outwardBagsCount < 0 || isNaN(outwardBagsCount)) {
    return { success: false, error: 'Cannot create outward: Bags count cannot be negative.' };
  }

  const Pledge = mongoose.models.Pledge || (await import('@/lib/models/Pledge')).default;
  const [outwards, selfTransfers, pledgeAgg] = await Promise.all([
    ColdOutward.find({
      inwardId: inward._id,
      remarks: { $nin: ['Ownership Transfer Out', 'Ownership Transfer Purchase'] },
      ...tenantFilter,
    }).lean(),
    ColdTransfer.find({
      originalInwardId: inward._id,
      transferType: { $ne: 'Purchase' },
      ...tenantFilter,
    }).lean(),
    Pledge.aggregate([
      { $match: { status: 'ACTIVE' } },
      { $unwind: '$items' },
      { $match: { 'items.inwardId': inward._id, 'items.storageType': 'COLD' } },
      { $group: { _id: null, totalPledged: { $sum: '$items.pledgedQuantity' } } },
    ]),
  ]);

  const totalPledged = pledgeAgg[0]?.totalPledged || 0;
  const calc = calculateRemainingInwardStock(inward, outwards, selfTransfers, {
    pledgedQty: totalPledged,
  });

  if (calc.physicalRemainingKg <= 0) {
    if (inward.status !== 'Completed' || inward.remainingQuantityKg !== 0 || inward.remainingBagsCount !== 0) {
      inward.status = 'Completed';
      inward.remainingQuantityKg = 0;
      inward.remainingBagsCount = 0;
      await inward.save();
    }
    return { success: false, error: 'Cannot create outward: Inward is already completed.' };
  }

  const inwardAvailable = Math.max(0, Math.round((calc.physicalRemainingKg - totalPledged) * 100) / 100);
  if (outwardQuantityKg > inwardAvailable) {
    if (totalPledged > 0) {
      return {
        success: false,
        error: `Quantity exceeds available stock. Physical remaining: ${calc.physicalRemainingKg} Kg, Pledged: ${totalPledged} Kg`,
      };
    }
    return {
      success: false,
      error: `Quantity exceeds the remaining stock for this specific Inward. Available: ${inwardAvailable} Kg`,
    };
  }

  if (outwardBagsCount > 0 && (inward.bagsCount || 0) > 0 && outwardBagsCount > calc.physicalRemainingBags) {
    return {
      success: false,
      error: `Bags count exceeds the remaining stock for this specific Inward. Available: ${calc.physicalRemainingBags} Bags`,
    };
  }

  // Stack-level validation so no individual stack can be oversold or doubly deducted
  if (params.stackNo !== undefined && params.stackNo !== null && inward.stackAllocations?.length > 0) {
    const stackQuery = {
      chamberName: params.chamberName,
      chamberNo: params.chamberNo,
      floorName: params.floorName,
      floorNo: params.floorNo,
      stackName: params.stackName,
      stackNo: params.stackNo,
    };
    const isWarehouseAlloc = params.clientModel === 'ColdWarehouse';
    const matchingAllocs = inward.stackAllocations.filter((a: any) => {
      if (inward.stockType === 'Both') {
        if (isWarehouseAlloc && a.stockType !== 'Purchase') return false;
        if (!isWarehouseAlloc && a.stockType === 'Purchase') return false;
      }
      return isSameColdStack(a, stackQuery);
    });

    if (matchingAllocs.length > 0) {
      const allocWeight = matchingAllocs.reduce((sum: number, a: any) => sum + (Number(a.allocatedWeight) || 0), 0);
      const stackOutWeight = outwards
        .filter((o: any) => isSameColdStack(o, stackQuery))
        .reduce((sum: number, o: any) => sum + (Number(o.quantityKg) || 0), 0);
      let stackTransWeight = 0;
      selfTransfers.forEach((t: any) => {
        (t.stackAllocations || []).forEach((ta: any) => {
          if (isSameColdStack(ta, stackQuery)) stackTransWeight += Number(ta.allocatedWeight) || 0;
        });
      });
      const stackRemaining = Math.max(0, Math.round((allocWeight - stackOutWeight - stackTransWeight) * 100) / 100);
      if (outwardQuantityKg > stackRemaining) {
        return {
          success: false,
          error: `Quantity exceeds remaining stock for Stack ${params.stackName || params.stackNo}. Available: ${stackRemaining} Kg`,
        };
      }
    }
  }

  const newRemainingKg = Math.max(0, Math.round((calc.physicalRemainingKg - outwardQuantityKg) * 100) / 100);
  const newRemainingBags = Math.max(0, calc.physicalRemainingBags - outwardBagsCount);
  const newStatus = newRemainingKg <= 0 ? 'Completed' : 'Partial';

  // Atomic optimistic update to prevent concurrent devices from overselling
  const prevRemKg = inward.remainingQuantityKg;
  const prevRemBags = inward.remainingBagsCount;
  const concurrencyFilter: any = {
    _id: inward._id,
    ...(prevRemKg !== undefined && prevRemKg !== null
      ? { remainingQuantityKg: prevRemKg }
      : { remainingQuantityKg: { $in: [null, undefined] } }),
    ...(prevRemBags !== undefined && prevRemBags !== null
      ? { remainingBagsCount: prevRemBags }
      : { remainingBagsCount: { $in: [null, undefined] } }),
  };

  const updated = await ColdInward.findOneAndUpdate(
    concurrencyFilter,
    {
      $set: {
        remainingQuantityKg: newRemainingKg,
        remainingBagsCount: newRemainingBags,
        status: newStatus,
      },
    },
    { new: true }
  );

  if (!updated) {
    return {
      success: false,
      error: 'Stock was updated by another transaction. Please refresh and try again.',
    };
  }

  return { success: true, inward: updated };
}

export async function createColdOutward(data: any) {
  await connectToDatabase();
  try {
    const session = await requireSession();
    if (!hasPermission(session, 'outward', 'create') || !hasPermission(session, 'outward', 'post')) {
      throw new Error('Forbidden: Insufficient permissions');
    }
    
    if (!data.truckNo || data.truckNo.trim() === '') {
      return { success: false, error: 'Cannot create outward: Truck Number is required.' };
    }

    if (!data.inwardId) {
      return { success: false, error: 'Cannot create outward: Inward ID is required.' };
    }

    const deductionResult = await validateAndDeductInwardStock(
      data.inwardId,
      {
        quantityKg: Number(data.quantityKg) || 0,
        bagsCount: Number(data.bagsCount) || 0,
        chamberName: data.chamberName,
        chamberNo: data.chamberNo,
        floorName: data.floorName,
        floorNo: data.floorNo,
        stackName: data.stackName,
        stackNo: data.stackNo,
        clientModel: data.clientModel,
      },
      getTenantFilter(session)
    );

    if (!deductionResult.success) {
      return { success: false, error: deductionResult.error };
    }
    const inward = deductionResult.inward;

    let rentRs = 0;
    let rentReason = '';
    let rentBreakdown: any = null;
    const commodity = await ColdCommodity.findById(data.commodityId);
    const outDate = data.date ? new Date(data.date) : new Date();
    
    if (commodity && commodity.seasonalPrices && commodity.seasonalPrices.length > 0) {
      const outTime = outDate.getTime();
      const season = commodity.seasonalPrices.find((s: any) => outTime >= new Date(s.fromDate).getTime() && outTime <= new Date(s.toDate).getTime()) || commodity.seasonalPrices[0];
      
      if (season) {
        const bagsLarge = Number(data.bagsCount) || 0;
        const bagsSmall = Number(data.jin) || 0;
        const bagsMixed = Number(data.mixed) || 0;
        const totalBags = bagsLarge + bagsSmall + bagsMixed;
        const quantityKg = Number(data.quantityKg) || 0;

        let pLarge = 0, pSmall = 0, pMixed = 0;
        let baseUnitRate = 0;

        if (commodity.priceType === 'Different Price') {
          pLarge = season.priceLarge || 0;
          pSmall = season.priceSmall || 0;
          pMixed = season.priceMixed || 0;
          baseUnitRate = pLarge; // Fallback for schema
          if (!pLarge && !pSmall && !pMixed) rentReason = 'Rates not found for any bag types';
        } else {
          // Same Price
          pLarge = season.pricePerKg || 0;
          pSmall = season.pricePerKg || 0;
          pMixed = season.pricePerKg || 0;
          baseUnitRate = season.pricePerKg || 0;
          if (!pLarge) rentReason = 'Price Per Unit not set';
        }

        const unitValidation = validateQuantityAndPricing(
          commodity,
          Number(data.quantityKg) || 0,
          totalBags
        );
        if (!unitValidation.valid && unitValidation.error) {
          rentReason = unitValidation.error;
        }

        const chargeResult = calculateStorageCharge({
          rate: season.pricePerKg || 0,
          rateLarge: season.priceLarge,
          rateSmall: season.priceSmall,
          rateMixed: season.priceMixed,
          priceType: commodity.priceType || 'Same Price',
          gradingType: commodity.gradingType,
          commodity,
          quantityKg: Number(data.quantityKg) || 0,
          bagsLarge,
          bagsSmall,
          bagsMixed,
          totalBags,
        });

        baseUnitRate = chargeResult.rateUsed;
        rentRs = chargeResult.amount;
        data.unitRate = baseUnitRate;
        data.unit = commodity.unit || 'KG';

        if (commodity.rentType === 'Per Month') {
          const perMonthResult = calculatePerMonthRent({
            inwardDate: inward.date,
            outwardDate: outDate,
            seasonalPrices: commodity.seasonalPrices,
            priceType: commodity.priceType || 'Same Price',
            unit: commodity.unit || 'KG',
            siUnit: commodity.siUnit,
            priceCalculationBasedOn: commodity.priceCalculationBasedOn,
            rentCalculationOn: commodity.rentCalculationOn,
            gradingType: commodity.gradingType,
            quantityKg: Number(data.quantityKg) || 0,
            bagsLarge: Number(data.bagsCount) || 0,
            bagsSmall: Number(data.jin) || 0,
            bagsMixed: Number(data.mixed) || 0,
            totalBags: (Number(data.bagsCount) || 0) + (Number(data.jin) || 0) + (Number(data.mixed) || 0),
          });
          rentRs = perMonthResult.totalRent;
          rentBreakdown = perMonthResult.monthBreakdown;
          if (!rentReason) rentReason = perMonthResult.rentReason;
        } else if (commodity.rentType === 'Daily Rate') {
          const dailyResult = calculateDailyRateRent({
            inwardDate: inward.date,
            outwardDate: outDate,
            seasonalPrices: commodity.seasonalPrices,
            priceType: commodity.priceType || 'Same Price',
            unit: commodity.unit || 'KG',
            siUnit: commodity.siUnit,
            priceCalculationBasedOn: commodity.priceCalculationBasedOn,
            rentCalculationOn: commodity.rentCalculationOn,
            gradingType: commodity.gradingType,
            quantityKg: Number(data.quantityKg) || 0,
            bagsLarge: Number(data.bagsCount) || 0,
            bagsSmall: Number(data.jin) || 0,
            bagsMixed: Number(data.mixed) || 0,
            totalBags: (Number(data.bagsCount) || 0) + (Number(data.jin) || 0) + (Number(data.mixed) || 0),
          });
          rentRs = dailyResult.totalRent;
          rentBreakdown = dailyResult.monthBreakdown;
          if (!rentReason) rentReason = dailyResult.rentReason;
        }
      } else {
        rentReason = 'Seasonal price not found for date';
      }
    } else {
      rentReason = 'Commodity pricing not configured';
    }

    if (data.grade === '') delete data.grade;

    const outwardReceiptNumber = await generateReceiptNumber(data.warehouseId, 'outward', data.chamberName || data.chamberNo?.toString());

    const outward = await ColdOutward.create(appendOwnership({
      ...data,
      receiptNumber: outwardReceiptNumber,
      totalBags: (Number(data.bagsCount) || 0) + (Number(data.jin) || 0) + (Number(data.mixed) || 0),
      clientModel: data.clientModel || 'Client',
      serviceType: data.serviceType,
      serviceChargeType: data.serviceChargeType,
      serviceRate: data.serviceRate,
      serviceAmount: data.serviceAmount,
      gradingApplied: data.gradingApplied,
      gradingChargeType: data.gradingChargeType,
      gradingRate: data.gradingRate,
      gradingCharge: data.gradingCharge,
      rentRs,
      rentReason,
      rentBreakdown,
      unitRate: data.unitRate,
      date: outDate,
      netWeightLoss: data.netWeightLoss,
      unit: commodity?.unit || 'KG',
      isCarryOver: data.isCarryOver || false,
      carryOverClientId: data.carryOverClientId,
      carryOverClientName: data.carryOverClientName,
    }, session));
    
    await logColdActivity({
      actionType: 'CREATE',
      module: 'Outward',
      recordId: outward._id.toString(),
      description: `Created Outward Receipt: ${outwardReceiptNumber}`,
      newValue: JSON.parse(JSON.stringify(outward)),
      sessionFallback: session
    });

    revalidatePath('/cold/outward');
    revalidatePath('/cold/floor-mapping');
    revalidatePath('/cold/inward');
    return { success: true, data: JSON.parse(JSON.stringify(outward)) };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}
export async function createBatchColdOutwards(payload: any) {
  await connectToDatabase();
  try {
    const session = await requireSession();
    let isPostingExistingDraft = false;
    if (payload.offlineTransactionId && typeof payload.offlineTransactionId === 'string') {
      const [existingSharedDraft, existingSyncState] = await Promise.all([
        ColdStorageOfflineDraft.exists({
          _id: payload.offlineTransactionId,
          userId: session.user.id,
          type: 'COLD_OUTWARD',
          status: { $in: ['DRAFT', 'CONFLICT'] },
          isDeleted: { $ne: true },
        }),
        ColdStorageOfflineDraftSyncState.exists({
          userId: session.user.id,
          transactionId: payload.offlineTransactionId,
          type: 'COLD_OUTWARD',
          status: { $ne: 'DELETED' },
        }),
      ]);
      isPostingExistingDraft = Boolean(existingSharedDraft || existingSyncState);
    }

    const canProceed = isPostingExistingDraft
      ? hasPermission(session, 'outward', 'post')
      : hasPermission(session, 'outward', 'create') && hasPermission(session, 'outward', 'post');
    if (!canProceed) {
      throw new Error('Forbidden: Insufficient permissions');
    }
    
    if (!payload.truckNo || payload.truckNo.trim() === '') {
      return { success: false, error: 'Cannot create batch outward: Truck Number is required.' };
    }

    if (!payload.items || !Array.isArray(payload.items) || payload.items.length === 0) {
      return { success: false, error: 'No items provided for batch.' };
    }

    if (payload.offlineTransactionId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.offlineTransactionId)) {
        return { success: false, error: 'Invalid offline transaction ID.' };
      }
      payload.items = payload.items.map((item: any, index: number) => ({
        ...item,
        offlineTransactionId: `${payload.offlineTransactionId}:${index}`,
      }));
      const existing = await ColdOutward.find({
        offlineTransactionId: {
          $in: payload.items.map((item: any) => item.offlineTransactionId),
        },
        ...getTenantFilter(session),
      }).lean();
      const existingIds = new Set(existing.map((item: any) => item.offlineTransactionId));
      if (existingIds.size === payload.items.length) {
        return { success: true, data: JSON.parse(JSON.stringify(existing)) };
      }
      payload.batchReceiptNumber = existing[0]?.receiptNumber;
      payload.items = payload.items.filter(
        (item: any) => !existingIds.has(item.offlineTransactionId),
      );
    }

    const batchId = payload.offlineTransactionId || new mongoose.Types.ObjectId().toString();
    const createdOutwards = [];

    const firstItem = payload.items[0];
    const warehouseId = firstItem.warehouseId || payload.warehouseId;
    const batchReceiptNumber = payload.batchReceiptNumber || await generateReceiptNumber(
      warehouseId,
      'outward',
      firstItem.chamberName || firstItem.chamberNo?.toString(),
    );

    for (const item of payload.items) {
      if (!item.inwardId) {
        return { success: false, error: 'Cannot create outward: Inward ID is required for all items.' };
      }

      const itemClientModel = item.clientModel || payload.clientModel || 'Client';
      const deductionResult = await validateAndDeductInwardStock(
        item.inwardId,
        {
          quantityKg: Number(item.quantityKg) || 0,
          bagsCount: Number(item.bagsCount) || 0,
          chamberName: item.chamberName,
          chamberNo: item.chamberNo,
          floorName: item.floorName,
          floorNo: item.floorNo,
          stackName: item.stackName,
          stackNo: item.stackNo,
          clientModel: itemClientModel,
        },
        getTenantFilter(session)
      );

      if (!deductionResult.success) {
        return { success: false, error: deductionResult.error };
      }
      const inward = deductionResult.inward;

      let rentRs = 0;
      let rentReason = '';
      let rentBreakdown: any = null;
      const commodity = await ColdCommodity.findById(item.commodityId);
      const outDate = payload.date ? new Date(payload.date) : new Date();
      
      if (commodity && commodity.seasonalPrices && commodity.seasonalPrices.length > 0) {
        const outTime = outDate.getTime();
        const season = commodity.seasonalPrices.find((s: any) => outTime >= new Date(s.fromDate).getTime() && outTime <= new Date(s.toDate).getTime()) || commodity.seasonalPrices[0];
        
        if (season) {
          const bagsLarge = Number(item.bagsCount) || 0;
          const bagsSmall = Number(item.jin) || 0;
          const bagsMixed = Number(item.mixed) || 0;
          const totalBags = bagsLarge + bagsSmall + bagsMixed;
          const quantityKg = Number(item.quantityKg) || 0;

          let pLarge = 0, pSmall = 0, pMixed = 0;
          let baseUnitRate = 0;

          if (commodity.priceType === 'Different Price') {
            pLarge = season.priceLarge || 0;
            pSmall = season.priceSmall || 0;
            pMixed = season.priceMixed || 0;
            baseUnitRate = pLarge;
            if (!pLarge && !pSmall && !pMixed) rentReason = 'Rates not found for any bag types';
          } else {
            baseUnitRate = season.pricePerKg || 0;
            if (!baseUnitRate) rentReason = 'Price Per Unit not set';
          }

          const chargeResult = calculateStorageCharge({
            rate: season.pricePerKg || 0,
            rateLarge: season.priceLarge,
            rateSmall: season.priceSmall,
            rateMixed: season.priceMixed,
            priceType: commodity.priceType || 'Same Price',
            gradingType: commodity.gradingType,
            commodity,
            quantityKg,
            bagsLarge,
            bagsSmall,
            bagsMixed,
            totalBags,
          });

          baseUnitRate = chargeResult.rateUsed;
          rentRs = chargeResult.amount;

          if (commodity.rentType === 'Per Month') {
            const perMonthResult = calculatePerMonthRent({
              inwardDate: inward.date,
              outwardDate: outDate,
              seasonalPrices: commodity.seasonalPrices,
              priceType: commodity.priceType || 'Same Price',
              unit: commodity.unit || 'KG',
              siUnit: commodity.siUnit,
              priceCalculationBasedOn: commodity.priceCalculationBasedOn,
              rentCalculationOn: commodity.rentCalculationOn,
              gradingType: commodity.gradingType,
              quantityKg: Number(item.quantityKg) || 0,
              bagsLarge: Number(item.bagsCount) || 0,
              bagsSmall: Number(item.jin) || 0,
              bagsMixed: Number(item.mixed) || 0,
              totalBags: (Number(item.bagsCount) || 0) + (Number(item.jin) || 0) + (Number(item.mixed) || 0),
            });
            rentRs = perMonthResult.totalRent;
            rentBreakdown = perMonthResult.monthBreakdown;
            if (!rentReason) rentReason = perMonthResult.rentReason;
          } else if (commodity.rentType === 'Daily Rate') {
            const dailyResult = calculateDailyRateRent({
              inwardDate: inward.date,
              outwardDate: outDate,
              seasonalPrices: commodity.seasonalPrices,
              priceType: commodity.priceType || 'Same Price',
              unit: commodity.unit || 'KG',
              siUnit: commodity.siUnit,
              priceCalculationBasedOn: commodity.priceCalculationBasedOn,
              rentCalculationOn: commodity.rentCalculationOn,
              gradingType: commodity.gradingType,
              quantityKg: Number(item.quantityKg) || 0,
              bagsLarge: Number(item.bagsCount) || 0,
              bagsSmall: Number(item.jin) || 0,
              bagsMixed: Number(item.mixed) || 0,
              totalBags: (Number(item.bagsCount) || 0) + (Number(item.jin) || 0) + (Number(item.mixed) || 0),
            });
            rentRs = dailyResult.totalRent;
            rentBreakdown = dailyResult.monthBreakdown;
            if (!rentReason) rentReason = dailyResult.rentReason;
          }
        } else {
          rentReason = 'Seasonal price not found for date';
        }
      } else {
        rentReason = 'Commodity pricing not configured';
      }

      if (item.grade === '') delete item.grade;

      const outward = await ColdOutward.create(appendOwnership({
        ...item,
        lotNo: item.lotNo || inward?.lotNo || undefined,
        receiptNumber: batchReceiptNumber,
        batchId: payload.batchId || batchId,
        date: outDate,
        totalBags: (Number(item.bagsCount) || 0) + (Number(item.jin) || 0) + (Number(item.mixed) || 0),
        rentRs,
        rentReason,
        rentBreakdown,
        clientId: item.clientId || payload.clientId,
        clientModel: item.clientModel || payload.clientModel || 'Client',
        truckNo: payload.truckNo,
        vehicleType: payload.vehicleType,
        weighbridgeSlipNo: payload.weighbridgeSlipNo,
        weighbridgeCharge: payload.weighbridgeCharge,
        grossWeight: item.grossWeight !== undefined ? item.grossWeight : payload.grossWeight,
        emptyWeight: item.emptyWeight !== undefined ? item.emptyWeight : payload.emptyWeight,
        kataBharati: item.kataBharati !== undefined ? item.kataBharati : payload.kataBharati,
        referencePersons: payload.referencePersons,
        remarks: payload.remarks,
        note: payload.note,
        serviceType: item.serviceType,
        serviceChargeType: item.serviceChargeType,
        serviceRate: item.serviceRate,
        serviceAmount: item.serviceAmount,
        gradingApplied: item.gradingApplied,
        gradingChargeType: item.gradingChargeType,
        gradingRate: item.gradingRate,
        gradingCharge: item.gradingCharge,
        netWeightLoss: item.netWeightLoss,
        unit: commodity?.unit || 'KG',
        isCarryOver: item.isCarryOver !== undefined ? item.isCarryOver : (payload.isCarryOver || false),
        carryOverClientId: item.carryOverClientId || payload.carryOverClientId,
        carryOverClientName: item.carryOverClientName || payload.carryOverClientName,
      }, session));
      createdOutwards.push(outward);
      
      await logColdActivity({
        actionType: 'CREATE',
        module: 'Bulk Upload',
        recordId: outward._id.toString(),
        description: `Created Outward Receipt (Batch): ${batchReceiptNumber}`,
        newValue: JSON.parse(JSON.stringify(outward)),
        sessionFallback: session
      });
    }
    
    revalidatePath('/cold/outward');
    revalidatePath('/cold/floor-mapping');
    revalidatePath('/cold/inward');
    return { success: true, data: JSON.parse(JSON.stringify(createdOutwards)) };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function resolveQRForColdOutward(qrCodeString: string) {
  await connectToDatabase();
  const session = await requireSession();
  const tenantFilter = getTenantFilter(session);

  if (!qrCodeString || typeof qrCodeString !== 'string') {
    return { success: false, error: 'Invalid QR code scanned.' };
  }

  const trimmed = qrCodeString.trim();

  const parseUrlPath = (str: string) => {
    try {
      if (str.startsWith('http://') || str.startsWith('https://')) {
        const url = new URL(str);
        return url.pathname;
      }
    } catch (e) {}
    return str;
  };

  const path = parseUrlPath(trimmed);
  const isTransferUrl = path.includes('/qr/transfer/');
  const isInwardUrl = path.includes('/qr/inward/') || path.includes('/cold/inward/qr/');

  let idOrQrId = trimmed;
  if (isTransferUrl) {
    idOrQrId = path.split('/qr/transfer/')[1]?.split('?')[0]?.split('/')[0] || trimmed;
  } else if (isInwardUrl) {
    if (path.includes('/qr/inward/')) {
      idOrQrId = path.split('/qr/inward/')[1]?.split('?')[0]?.split('/')[0] || trimmed;
    } else if (path.includes('/cold/inward/qr/')) {
      idOrQrId = path.split('/cold/inward/qr/')[1]?.split('?')[0]?.split('/')[0] || trimmed;
    }
  }

  ColdCommodity.init();
  ColdInward.init();
  ColdTransfer.init();

  // 1. Try ColdTransfer lookup if URL specifies transfer or ID format matches
  let transfer: any = null;
  if (isTransferUrl || (mongoose.Types.ObjectId.isValid(idOrQrId) && !isInwardUrl)) {
    if (mongoose.Types.ObjectId.isValid(idOrQrId)) {
      transfer = await ColdTransfer.findOne({ _id: idOrQrId, ...tenantFilter })
        .populate('fromClientId', 'name')
        .populate('toClientId', 'name')
        .populate('commodityId', 'name type unit siUnit priceCalculationBasedOn')
        .populate('warehouseId', 'name chambers')
        .lean();
    }
  }

  if (transfer) {
    const newOwnerId = transfer.toClientId._id ? transfer.toClientId._id.toString() : transfer.toClientId.toString();
    const newOwnerModel = transfer.toClientModel || 'Client';

    let newInward: any = null;
    if (transfer.newInwardId) {
      newInward = await ColdInward.findById(transfer.newInwardId)
        .populate('commodityId', 'name type unit siUnit priceCalculationBasedOn')
        .populate('warehouseId')
        .lean();
    }

    if (!newInward && transfer.originalInwardId) {
      newInward = await ColdInward.findById(transfer.originalInwardId)
        .populate('commodityId', 'name type unit siUnit priceCalculationBasedOn')
        .populate('warehouseId')
        .lean();
    }

    if (!newInward) {
      return { success: false, error: 'Associated inward stock record for transfer not found.' };
    }

    const availableForNewOwner = await getAvailableInwardsForClient(newOwnerId, newOwnerModel === 'ColdWarehouse');
    const matchedInward = availableForNewOwner.find((inv: any) => inv._id === newInward._id.toString());

    if (!matchedInward || matchedInward.availableQty <= 0) {
      return { 
        success: false, 
        error: `Transferred stock for ${transfer.toClientId?.name || 'New Client'} has no available stock remaining.`,
        clientName: transfer.toClientId?.name,
        clientId: newOwnerId,
        clientModel: newOwnerModel
      };
    }

    return {
      success: true,
      qrType: 'transfer',
      clientId: newOwnerId,
      clientModel: newOwnerModel,
      clientName: transfer.toClientId?.name,
      inward: matchedInward,
      message: `Ownership Transfer QR loaded for ${transfer.toClientId?.name}. Available transferred stock: ${matchedInward.availableQty.toFixed(2)} KG.`
    };
  }

  // 2. Try ColdInward lookup by qrId or _id
  let inward: any = null;
  if (isInwardUrl || !isTransferUrl) {
    inward = await ColdInward.findOne({ qrId: idOrQrId, ...tenantFilter })
      .populate('clientId', 'name')
      .populate('commodityId', 'name type unit siUnit priceCalculationBasedOn')
      .populate('warehouseId')
      .lean();

    if (!inward && mongoose.Types.ObjectId.isValid(idOrQrId)) {
      inward = await ColdInward.findOne({ _id: idOrQrId, ...tenantFilter })
        .populate('clientId', 'name')
        .populate('commodityId', 'name type unit siUnit priceCalculationBasedOn')
        .populate('warehouseId')
        .lean();
    }
  }

  if (inward) {
    const clientId = inward.clientId._id ? inward.clientId._id.toString() : inward.clientId.toString();
    const isWarehouse = false;

    const availableInwards = await getAvailableInwardsForClient(clientId, isWarehouse);
    const matchedInward = availableInwards.find((inv: any) => inv._id === inward._id.toString());

    if (!matchedInward || matchedInward.availableQty <= 0) {
      return {
        success: false,
        error: `Inward receipt for ${inward.clientId?.name || 'Client'} has no remaining available stock after outwards/transfers.`,
        clientName: inward.clientId?.name,
        clientId: clientId,
        clientModel: 'Client'
      };
    }

    return {
      success: true,
      qrType: 'inward',
      clientId: clientId,
      clientModel: 'Client',
      clientName: inward.clientId?.name,
      inward: matchedInward,
      message: `Inward Receipt QR loaded for ${inward.clientId?.name}. Remaining available stock: ${matchedInward.availableQty.toFixed(2)} KG.`
    };
  }

  return { success: false, error: 'No matching Inward or Ownership Transfer record found for scanned QR code.' };
}
