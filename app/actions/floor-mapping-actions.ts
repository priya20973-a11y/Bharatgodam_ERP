'use server';

import connectToDatabase from '@/lib/mongoose';
import ColdWarehouse from '@/lib/models/ColdWarehouse';
import ColdInward from '@/lib/models/ColdInward';
import ColdOutward from '@/lib/models/ColdOutward';
import ColdTransfer from '@/lib/models/ColdTransfer';
import { hasPermission } from '@/lib/permissions';
import { requireSession, getTenantFilter, getWarehouseFilter } from '@/lib/ownership';
import { Types } from 'mongoose';
import {
  formatChamberDisplay,
  formatFloorName,
  formatFloorDisplay,
  normalizeChamberIdentifier,
  isSameColdStack,
} from '@/lib/utils/cold-naming';

export async function getFloorInventory(warehouseId: string, chamberName: string, floorNo: number) {
  try {
    await connectToDatabase();
    const session = await requireSession();
    const tenantFilter = getTenantFilter(session);

    // Get the warehouse layout details
    const warehouse = await ColdWarehouse.findOne({ _id: warehouseId, ...tenantFilter, ...getWarehouseFilter(session, '_id') }).lean();
    if (!warehouse) throw new Error('Warehouse not found');

    const chamber = warehouse.chambers.find((c: any) => c.name === chamberName || c.chamberNo === parseInt(chamberName));
    if (!chamber) throw new Error('Chamber not found');

    const floor = chamber.floors.find((f: any) => f.floorNo === floorNo);
    if (!floor) throw new Error('Floor not found');

    const chamberCandidates = Array.from(
      new Set(
        [
          chamberName,
          chamber?.name,
          chamber?.chamberNo !== undefined && chamber?.chamberNo !== null ? String(chamber.chamberNo) : null,
          chamber?.chamberNo !== undefined && chamber?.chamberNo !== null ? `Chamber ${chamber.chamberNo}` : null,
        ].filter(Boolean) as string[]
      )
    );

    // Get all inwards for this floor
    const inwards = await ColdInward.find({
      $and: [
        {
          $or: [
            { warehouseId },
            { 'stackAllocations.warehouseId': warehouseId }
          ]
        },
        {
          $or: [
            { 'stackAllocations.chamberName': { $in: chamberCandidates } },
            ...(chamber?.chamberNo !== undefined && chamber?.chamberNo !== null
              ? [{ 'stackAllocations.chamberNo': chamber.chamberNo }]
              : [])
          ]
        }
      ],
      'stackAllocations.floorNo': floorNo,
      ...tenantFilter
    }).populate('commodityId', 'name type').populate('clientId', 'name').lean();

    // Get all outwards for this floor
    const outwards = await ColdOutward.find({
      warehouseId,
      $or: [
        { chamberName: { $in: chamberCandidates } },
        ...(chamber?.chamberNo !== undefined && chamber?.chamberNo !== null
          ? [{ chamberNo: chamber.chamberNo }]
          : [])
      ],
      floorNo,
      remarks: { $nin: ['Ownership Transfer Out', 'Ownership Transfer Purchase'] },
      ...tenantFilter
    })
      .populate('clientId', 'name clientType')
      .populate('commodityId', 'name type')
      .populate('inwardId')
      .lean();

    // Fetch previous owners & outgoing Self transfers via ColdTransfer
    const inwardIds = inwards.map((i: any) => i._id);
    const [transfers, outgoingTransfers] = await Promise.all([
      ColdTransfer.find({ newInwardId: { $in: inwardIds } })
        .populate('fromClientId', 'name')
        .lean(),
      ColdTransfer.find({
        originalInwardId: { $in: inwardIds },
        transferType: { $ne: 'Purchase' },
        ...tenantFilter,
      }).lean(),
    ]);
    
    const previousOwnerMap = new Map();
    transfers.forEach((t: any) => {
      if (t.newInwardId && t.fromClientId) {
        previousOwnerMap.set(t.newInwardId.toString(), t.fromClientId.name || '-');
      }
    });

    // Group active inventory by stack
    const stacksMap = new Map();
    
    floor.stacks.forEach((s: any) => {
      const customCapKey1 = `${chamber.chamberNo}-${floor.floorNo}-${s.stackNo}`;
      const customCapKey2 = `${chamber.name || chamber.chamberNo}-${floor.name || floor.floorNo}-${s.stackNo}`;
      let customCap: number | undefined = undefined;
      if (warehouse.customStackCapacities) {
        if (typeof (warehouse.customStackCapacities as any).get === 'function') {
          customCap = (warehouse.customStackCapacities as any).get(customCapKey1) || (warehouse.customStackCapacities as any).get(customCapKey2);
        } else {
          customCap = (warehouse.customStackCapacities as any)[customCapKey1] || (warehouse.customStackCapacities as any)[customCapKey2];
        }
      }
      const cap = Number(s.capacity || customCap || warehouse.stackCapacity || 1000);

      stacksMap.set(s.stackNo, {
        stackNo: s.stackNo,
        capacity: cap,
        usedCapacity: 0,
        clients: new Set(),
        commodities: new Map(), // map commodity display string to qty
        totalBags: 0,
        receiptNos: new Set(),
        records: []
      });
    });

    // Map outwards by inwardId_stackNo -> total outward weight and bags
    const remainingOutwardMap = new Map<string, { weight: number; bags: number; jin: number; mixed: number }>();
    outwards.forEach((o: any) => {
      const inwardIdStr = (o.inwardId?._id || o.inwardId)?.toString();
      if (inwardIdStr && o.stackNo) {
        const key = `${inwardIdStr}_${o.stackNo}`;
        const current = remainingOutwardMap.get(key) || { weight: 0, bags: 0, jin: 0, mixed: 0 };
        remainingOutwardMap.set(key, {
          weight: current.weight + (Number(o.quantityKg) || 0),
          bags: current.bags + (Number(o.bagsCount) || 0),
          jin: current.jin + (Number(o.jin) || 0),
          mixed: current.mixed + (Number(o.mixed) || 0),
        });
      }
    });

    // Map outgoing Self transfers on this floor/chamber by inwardId_stackNo -> transferred weight and bags
    const remainingTransferMap = new Map<string, { weight: number; bags: number }>();
    const targetChamberNorm = normalizeChamberIdentifier(chamber.name || chamberName, chamber.chamberNo);
    outgoingTransfers.forEach((t: any) => {
      const origIdStr = t.originalInwardId?.toString();
      if (!origIdStr || !Array.isArray(t.stackAllocations)) return;
      t.stackAllocations.forEach((ta: any) => {
        const taChamberNorm = normalizeChamberIdentifier(ta.chamberName, ta.chamberNo);
        const sameChamber =
          taChamberNorm === targetChamberNorm ||
          (chamber.chamberNo !== undefined && ta.chamberNo === chamber.chamberNo);
        if (sameChamber && ta.floorNo === floorNo && ta.stackNo) {
          const key = `${origIdStr}_${ta.stackNo}`;
          const current = remainingTransferMap.get(key) || { weight: 0, bags: 0 };
          remainingTransferMap.set(key, {
            weight: current.weight + (Number(ta.allocatedWeight) || 0),
            bags: current.bags + (Number(ta.bagsCount) || 0),
          });
        }
      });
    });

    // Process inwards
    inwards.forEach((inward: any) => {
      if (!inward.stackAllocations) return;
      const inwardIdStr = inward._id.toString();

      let totalJinOutForFloor = 0;
      let totalMixedOutForFloor = 0;
      remainingOutwardMap.forEach((val, key) => {
        if (key.startsWith(`${inwardIdStr}_`)) {
          totalJinOutForFloor += val.jin;
          totalMixedOutForFloor += val.mixed;
        }
      });
      let remainingExtraJin = Math.max(0, (Number(inward.jin) || 0) - totalJinOutForFloor);
      let remainingExtraMixed = Math.max(0, (Number(inward.mixed) || 0) - totalMixedOutForFloor);

      inward.stackAllocations.forEach((alloc: any) => {
        const matchChamber = isSameColdStack(
          { chamberName: alloc.chamberName, chamberNo: alloc.chamberNo, floorNo: alloc.floorNo, stackNo: alloc.stackNo },
          { chamberName: chamber.name || chamberName, chamberNo: chamber.chamberNo, floorNo, stackNo: alloc.stackNo }
        );

        if (matchChamber && alloc.floorNo === floorNo) {
          const s = stacksMap.get(alloc.stackNo);
          if (s) {
            const key = `${inwardIdStr}_${alloc.stackNo}`;
            const remOut = remainingOutwardMap.get(key) || { weight: 0, bags: 0, jin: 0, mixed: 0 };
            const remTrans = remainingTransferMap.get(key) || { weight: 0, bags: 0 };

            let allocAvailable = Number(alloc.allocatedWeight) || 0;
            if (remOut.weight > 0) {
              const deductOut = Math.min(allocAvailable, remOut.weight);
              allocAvailable -= deductOut;
              remOut.weight -= deductOut;
            }
            if (remTrans.weight > 0 && allocAvailable > 0) {
              const deductTrans = Math.min(allocAvailable, remTrans.weight);
              allocAvailable -= deductTrans;
              remTrans.weight -= deductTrans;
            }
            allocAvailable = Math.max(0, Math.round(allocAvailable * 100) / 100);

            let allocBagsAvailable = Number(alloc.bagsCount) || 0;
            if (remOut.bags > 0) {
              const deductBags = Math.min(allocBagsAvailable, remOut.bags);
              allocBagsAvailable -= deductBags;
              remOut.bags -= deductBags;
            }
            if (remTrans.bags > 0 && allocBagsAvailable > 0) {
              const deductTransBags = Math.min(allocBagsAvailable, remTrans.bags);
              allocBagsAvailable -= deductTransBags;
              remTrans.bags -= deductTransBags;
            }
            allocBagsAvailable = Math.max(0, allocBagsAvailable);

            remainingOutwardMap.set(key, remOut);
            remainingTransferMap.set(key, remTrans);

            s.usedCapacity += allocAvailable;

            if (allocAvailable > 0) {
              const extraJin = remainingExtraJin;
              const extraMixed = remainingExtraMixed;
              remainingExtraJin = 0;
              remainingExtraMixed = 0;
              const recordBags = allocBagsAvailable + extraJin + extraMixed;

              s.totalBags += recordBags;

              const receiptNo = inward.receiptNumber || inward.weighbridgeSlipNo || `INW-${inwardIdStr.slice(-6).toUpperCase()}`;
              s.receiptNos.add(receiptNo);

              const resolvedClientName = inward.clientId?.name || inward.farmerName || inward.referencePersons?.[0]?.name || 'Unknown';
              if (resolvedClientName && resolvedClientName !== 'Unknown') {
                s.clients.add(resolvedClientName);
              }

              const type = inward.commodityId?.type ? ` (${inward.commodityId.type})` : '';
              const gradeOrWet = inward.grade ? `(${inward.grade})` : (inward.gradingType && inward.gradingType !== 'Grading' ? `(${inward.gradingType})` : '');
              const commodityDisplay = `${inward.commodityId?.name || 'Unknown'}${type}${gradeOrWet}`;

              const currentQty = s.commodities.get(commodityDisplay) || 0;
              s.commodities.set(commodityDisplay, currentQty + allocAvailable);

              s.records.push({
                inwardId: inwardIdStr,
                clientName: resolvedClientName,
                farmerName: inward.farmerName || '-',
                referencePerson: inward.referencePersons && inward.referencePersons.length > 0 ? inward.referencePersons.map((rp: any) => rp.name).join(', ') : '-',
                commodity: commodityDisplay,
                quantity: allocAvailable,
                bags: recordBags,
                inwardDate: inward.date ? new Date(inward.date).toLocaleDateString('en-GB') : '-',
                previousOwner: previousOwnerMap.get(inwardIdStr) || '-'
              });
            }
          }
        }
      });
    });

    const stackData = Array.from(stacksMap.values()).map(s => {
      const activeCommodities = Array.from(s.commodities.entries())
        .filter(([_, qty]: any) => qty > 0)
        .map(([name, _]: any) => name);

      const capacity = Number(s.capacity || 1000);
      const usedCapacity = Math.round(s.usedCapacity * 100) / 100;
      const availableCapacity = Math.max(0, Math.round((capacity - usedCapacity) * 100) / 100);

      // Rules:
      // Used >= Capacity -> FULL
      // Used > 0 && Used < Capacity -> PARTIAL
      // Used = 0 -> EMPTY
      let status = 'Empty';
      if (usedCapacity >= capacity - 0.01) {
        status = 'Full';
      } else if (usedCapacity > 0) {
        status = 'Partial';
      }

      return {
        stackNo: s.stackNo,
        capacity,
        usedCapacity,
        availableCapacity,
        clients: Array.from(s.clients),
        commodities: activeCommodities,
        bags: Math.max(0, s.totalBags),
        receiptNos: Array.from(s.receiptNos),
        status,
        records: s.records.filter((r: any) => r.quantity > 0)
      };
    });

    return {
      success: true,
      data: {
        warehouseId,
        chamberNo: chamber.chamberNo,
        chamberName: chamber.name || chamberName,
        floorNo,
        floorName: floor.name,
        stackLayout: floor.stackLayout || warehouse.stackLayout || 'ROW_WISE',
        gridRows: floor.gridRows || warehouse.gridRows,
        gridCols: floor.gridCols || warehouse.gridCols,
        customLayout: (floor.customLayout && floor.customLayout.length > 0) ? floor.customLayout : warehouse.customLayout,
        noOfStacks: floor.stacks.length,
        stacks: stackData
      }
    };

  } catch (error: any) {
    console.error('getFloorInventory Error:', error);
    return { success: false, error: error.message };
  }
}

export async function getWarehouseQRs(warehouseId: string) {
  try {
    await connectToDatabase();
    const session = await requireSession();
    const tenantFilter = getTenantFilter(session);

    const warehouse = await ColdWarehouse.findOne({
      _id: warehouseId,
      ...tenantFilter,
      ...getWarehouseFilter(session, '_id'),
    }).lean();

    if (!warehouse) {
      return { success: false, error: 'Warehouse not found' };
    }

    const stacks: Array<{
      chamberName: string;
      chamberDisplay: string;
      floorNo: number;
      floorName: string;
      floorDisplay: string;
      stackNo: number;
      locationId: string;
    }> = [];

    const chambers = warehouse.chambers || [];
    for (const c of chambers) {
      const chamberName = (c.name || c.chamberNo?.toString() || 'Chamber').toString();
      const chamberDisplay = formatChamberDisplay(c.name || c.chamberNo, c.chamberNo);
      const floors = c.floors || [];
      for (const f of floors) {
        const floorName = f.name || formatFloorName(null, f.floorNo);
        const floorDisplay = formatFloorDisplay(f.name, f.floorNo);
        const floorStacks = f.stacks || [];
        for (const s of floorStacks) {
          stacks.push({
            chamberName,
            chamberDisplay,
            floorNo: f.floorNo,
            floorName,
            floorDisplay,
            stackNo: s.stackNo,
            locationId: `${chamberDisplay}/${floorDisplay}/S${s.stackNo}`,
          });
        }
      }
    }

    return {
      success: true,
      data: {
        warehouseId: warehouse._id.toString(),
        warehouseName: warehouse.name,
        stacks,
      },
    };
  } catch (err: any) {
    console.error('getWarehouseQRs error:', err);
    return { success: false, error: err.message || 'Failed to fetch warehouse QR codes' };
  }
}


