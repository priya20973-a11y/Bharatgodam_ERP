'use server';

import connectToDatabase from '@/lib/mongoose';
import ColdWarehouse from '@/lib/models/ColdWarehouse';
import ReceiptSequence from '@/lib/models/ReceiptSequence';
import { revalidatePath } from 'next/cache';
import { hasPermission } from '@/lib/permissions';
import { appendOwnership, getTenantFilter, requireSession, isAdmin, getWarehouseFilter } from '@/lib/ownership';
import { getDb } from '@/lib/mongodb';
import mongoose from 'mongoose';
import { logColdActivity } from '@/lib/cold-logger';
import { getMultipleStackCapacities } from './cold-inward-actions';

export async function getColdWarehouses(options?: { includeInactive?: boolean }) {
  await connectToDatabase();
  const session = await requireSession();
  const allowedStatuses = ['ACTIVE'];
  if (options?.includeInactive) {
    allowedStatuses.push('INACTIVE');
  }
  
  const warehouses = await ColdWarehouse.find({ status: { $in: allowedStatuses }, ...getTenantFilter(session), ...getWarehouseFilter(session, '_id') }).sort({ name: 1 }).lean();
  
  const db = await getDb();
  const uniqueUserIds = [...new Set(warehouses.map(w => w.userId?.toString()).filter(Boolean))];
  const userIds = uniqueUserIds.map(id => new mongoose.Types.ObjectId(id as string));
  const users = userIds.length > 0 ? await db.collection('users').find({ _id: { $in: userIds } }).project({ _id: 1, fullName: 1, email: 1, companyName: 1 }).toArray() : [];
  const userMap = new Map(users.map(u => [u._id.toString(), { fullName: u.fullName, email: u.email, companyName: u.companyName }]));
  
  const nameCounts = new Map<string, number>();
  warehouses.forEach(w => {
    const n = w.name?.toLowerCase() || '';
    nameCounts.set(n, (nameCounts.get(n) || 0) + 1);
  });
  
  return JSON.parse(JSON.stringify(warehouses.map(w => {
    const userId = w.userId?.toString();
    const userInfo = userId ? userMap.get(userId) : null;
    const wspName = userInfo?.companyName || userInfo?.fullName || userInfo?.email || (w.userId ? 'Unknown' : 'System');
    const addedBy = userInfo?.fullName || userInfo?.email || (w.userId ? 'Unknown' : 'System');
    
    let displayName = w.name;
    if (isAdmin(session)) {
      const isDuplicate = (nameCounts.get(w.name?.toLowerCase() || '') || 0) > 1;
      if (isDuplicate) {
        displayName = `${w.name} (${wspName})`;
      }
    }

    return {
      ...w.toObject?.() || w,
      name: displayName,
      wspName,
      addedBy,
    };
  })));
}

function validateUniqueFloorNames(
  chambers: Array<{ name?: string; chamberNo?: number; floors?: Array<{ name?: string; floorNo?: number }> }>
): string | null {
  for (let cIdx = 0; cIdx < chambers.length; cIdx++) {
    const chamber = chambers[cIdx];
    const seenFloorNames = new Set<string>();
    const floors = chamber.floors || [];

    for (let fIdx = 0; fIdx < floors.length; fIdx++) {
      const floorName = (floors[fIdx]?.name || '').trim();
      if (!floorName) continue;

      const normalized = floorName.toLowerCase();
      if (seenFloorNames.has(normalized)) {
        const chamberLabel = chamber.name || `Chamber ${chamber.chamberNo || cIdx + 1}`;
        return `Duplicate floor name "${floorName}" in ${chamberLabel}. Floor names must be unique within the same chamber.`;
      }
      seenFloorNames.add(normalized);
    }
  }
  return null;
}

export async function createColdWarehouse(data: {
  name: string;
  address: string;
  warehouseDescription?: string;
  noOfChambers: number;
  noOfFloors: number;
  noOfStacks: number;
  sameFloorsPerChamber?: boolean;
  sameStacksPerFloor?: boolean;
  sameStackLayoutPerFloor?: boolean;
  stackNumberingOption?: 'RESTART_PER_FLOOR' | 'CONTINUE_ACROSS_FLOORS' | 'CUSTOM_PER_FLOOR';
  chamberFloorsConfig?: number[];
  floorStacksConfig?: Record<string, number>;
  floorCustomNumberingConfig?: Record<string, { startNo: number; count: number }>;
  stackCapacity: number;
  bufferCapacity?: number;
  stackLayout: string;
  gridRows?: number;
  gridCols?: number;
  customLayout?: any[];
  referencePersons?: any[];
  aadhaarNo?: string;
  panNo?: string;
  gstin?: string;
  bankDetails?: any;
  warehouseLogo?: string;
  termsAndConditions?: string;
  chamberNames?: string[];
  floorNames?: string[];
  chamberCustomNames?: Record<number, string>;
  floorCustomNames?: Record<string, string>;
  floorLayoutConfig?: Record<string, {
    stackLayout: string;
    gridRows: number;
    gridCols: number;
    customLayout?: any[];
  }>;
  customStackCapacities?: Record<string, number>;
}) {
  await connectToDatabase();
  try {
    const session = await requireSession();
    if (!hasPermission(session, 'warehouse', 'create')) throw new Error('Forbidden: Insufficient permissions');
    
    const email = session.user.email?.trim().toLowerCase() || null;
    const ownerFilter: any = {
      $or: [
        { userId: session.user.id },
        ...(email ? [{ userEmail: { $regex: new RegExp(`^${email.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}$`, 'i') } }] : [])
      ]
    };
    
    const existingWarehouse = await ColdWarehouse.findOne({
      ...ownerFilter,
      name: data.name
    });
    
    if (existingWarehouse) {
      return { success: false, error: 'Cold Warehouse name already exists for this WSP. Please use a different name.' };
    }

    // Dynamic hierarchy generation
    const sameFloors = data.sameFloorsPerChamber !== false;
    const sameStacks = data.sameStacksPerFloor !== false;
    const numberingOption = data.stackNumberingOption || 'RESTART_PER_FLOOR';
    const customCapacities = data.customStackCapacities || {};

    let totalCapacity = 0;
    let totalStacksCount = 0;
    let maxFloorsCount = 0;
    let currentStackNumber = 1;

    const chambers = [];
    for (let c = 1; c <= data.noOfChambers; c++) {
      const chamberFloorsCount = sameFloors
        ? data.noOfFloors
        : (data.chamberFloorsConfig?.[c - 1] || 1);

      if (chamberFloorsCount > maxFloorsCount) {
        maxFloorsCount = chamberFloorsCount;
      }

      const floors = [];
      for (let f = 1; f <= chamberFloorsCount; f++) {
        const floorStacksCount = sameStacks
          ? data.noOfStacks
          : (data.floorStacksConfig?.[`${c}-${f}`] || 1);

        if (numberingOption === 'RESTART_PER_FLOOR') {
          currentStackNumber = 1;
        }

        let currentFloorStackStart = currentStackNumber;
        let actualFloorStacksCount = floorStacksCount;

        if (numberingOption === 'CUSTOM_PER_FLOOR' && data.floorCustomNumberingConfig) {
          const customConfig = data.floorCustomNumberingConfig[`${c}-${f}`];
          if (customConfig) {
            currentFloorStackStart = customConfig.startNo;
            actualFloorStacksCount = customConfig.count;
          }
        }

        const stacks = [];
        for (let s = 1; s <= actualFloorStacksCount; s++) {
          const stackNo = numberingOption === 'CUSTOM_PER_FLOOR' 
            ? currentFloorStackStart + s - 1 
            : currentStackNumber;
          const customCapKey = `${c}-${f}-${stackNo}`;
          const customCapKeyIdx = `${c}-${f}-${s}`;
          const customCap = customCapacities[customCapKey] !== undefined ? customCapacities[customCapKey] : customCapacities[customCapKeyIdx];
          const sCapacity = customCap !== undefined && Number(customCap) > 0 ? Number(customCap) : data.stackCapacity;

          stacks.push({
            name: `Stack ${stackNo}`,
            stackNo: stackNo,
            capacity: sCapacity
          });
          if (numberingOption !== 'CUSTOM_PER_FLOOR') {
            currentStackNumber++;
          }
          totalStacksCount++;
          totalCapacity += sCapacity;
        }

        const rawFloorName = data.floorCustomNames?.[`${c}-${f}`] || (data.floorNames && data.floorNames[f - 1]);
        const floorName = rawFloorName && rawFloorName.trim() !== '' ? rawFloorName.trim() : `Floor ${f}`;

        const floorLayout = data.floorLayoutConfig?.[`${c}-${f}`] || {
          stackLayout: data.stackLayout || 'ROW_WISE',
          gridRows: data.gridRows || Math.ceil(Math.sqrt(floorStacksCount)),
          gridCols: data.gridCols || Math.ceil(floorStacksCount / (data.gridRows || Math.ceil(Math.sqrt(floorStacksCount)))),
          customLayout: data.customLayout
        };

        floors.push({
          name: floorName,
          floorNo: f,
          stacks,
          stackLayout: floorLayout.stackLayout || 'ROW_WISE',
          gridRows: floorLayout.gridRows,
          gridCols: floorLayout.gridCols,
          customLayout: floorLayout.customLayout
        });
      }

      const rawChamberName = data.chamberCustomNames?.[c] || (data.chamberNames && data.chamberNames[c - 1]);
      const chamberName = rawChamberName && rawChamberName.trim() !== '' ? rawChamberName.trim() : `Chamber ${c}`;
      chambers.push({
        name: chamberName,
        chamberNo: c,
        floors
      });
    }

    const floorNameError = validateUniqueFloorNames(chambers);
    if (floorNameError) {
      return { success: false, error: floorNameError };
    }

    const warehouse = await ColdWarehouse.create(appendOwnership({
      ...data,
      noOfFloors: sameFloors ? data.noOfFloors : maxFloorsCount,
      noOfStacks: sameStacks ? data.noOfStacks : totalStacksCount,
      totalCapacity,
      chambers,
      status: 'ACTIVE',
    }, session));
    
    // Assign a warehouseId (e.g., CWH-XXXX)
    warehouse.warehouseId = `CWH-${warehouse._id.toString().slice(-4).toUpperCase()}`;
    await warehouse.save();

    await logColdActivity({
      actionType: 'CREATE',
      module: 'Warehouse Master',
      recordId: warehouse._id.toString(),
      description: `Created warehouse: ${warehouse.name}`,
      newValue: JSON.parse(JSON.stringify(warehouse)),
      sessionFallback: session
    });

    revalidatePath('/dashboard/warehouses');
    return { success: true, data: JSON.parse(JSON.stringify(warehouse)) };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function updateColdWarehouse(id: string, data: Partial<{
  name: string;
  warehouseId?: string;
  address: string;
  warehouseDescription?: string;
  referencePersons: any[];
  aadhaarNo: string;
  panNo: string;
  gstin: string;
  bankDetails: any;
  warehouseLogo: string;
  termsAndConditions?: string;
  sameStackLayoutPerFloor?: boolean;
  chambers: any[];
  floorNames: string[];
  chamberCustomNames?: Record<number, string>;
  floorCustomNames?: Record<string, string>;
  bufferCapacity?: number;
  stackCapacity?: number;
  customStackCapacities?: Record<string, number>;
  receiptConfig?: any;
}>) {
  await connectToDatabase();
  try {
    const session = await requireSession();
    if (!hasPermission(session, 'warehouse', 'edit')) throw new Error('Forbidden: Insufficient permissions');
    
    // Fetch warehouse first
    const warehouse = await ColdWarehouse.findOne({ _id: id, ...getTenantFilter(session), ...getWarehouseFilter(session, '_id') });
    if (!warehouse) {
      throw new Error('Cold Warehouse not found');
    }

    const previousValue = JSON.parse(JSON.stringify(warehouse));

    if (data.name) {
      const email = session.user.email?.trim().toLowerCase() || null;
      const ownerFilter: any = {
        $or: [
          { userId: session.user.id },
          ...(email ? [{ userEmail: { $regex: new RegExp(`^${email.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}$`, 'i') } } ] : [])
        ]
      };
      
      const duplicate = await ColdWarehouse.findOne({
        ...ownerFilter,
        name: data.name,
        _id: { $ne: new mongoose.Types.ObjectId(id) }
      });
      if (duplicate) {
        return { success: false, error: 'Cold Warehouse name already exists for this WSP.' };
      }
    }

    if (data.warehouseId !== undefined && data.warehouseId.trim() !== '') {
      const email = session.user.email?.trim().toLowerCase() || null;
      const ownerFilter: any = {
        $or: [
          { userId: session.user.id },
          ...(email ? [{ userEmail: { $regex: new RegExp(`^${email.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}$`, 'i') } } ] : [])
        ]
      };
      const duplicateId = await ColdWarehouse.findOne({
        ...ownerFilter,
        warehouseId: data.warehouseId.trim(),
        _id: { $ne: new mongoose.Types.ObjectId(id) }
      });
      if (duplicateId) {
        return { success: false, error: 'Warehouse ID already exists.' };
      }
      warehouse.warehouseId = data.warehouseId.trim();
    }

    // Only allow specific updates to avoid corrupting stack layouts/hierarchy
    if (data.name) warehouse.name = data.name;
    if (data.address) warehouse.address = data.address;
    if (data.warehouseDescription !== undefined) {
      warehouse.warehouseDescription = data.warehouseDescription.trim();
    }
    if (data.referencePersons) warehouse.referencePersons = data.referencePersons as any;
    if (data.aadhaarNo !== undefined) warehouse.aadhaarNo = data.aadhaarNo;
    if (data.panNo !== undefined) warehouse.panNo = data.panNo;
    if (data.gstin !== undefined) warehouse.gstin = data.gstin;
    if (data.bankDetails !== undefined) {
      warehouse.bankDetails = data.bankDetails;
      warehouse.markModified('bankDetails');
    }
    if (data.warehouseLogo && data.warehouseLogo.trim() !== '') {
      warehouse.warehouseLogo = data.warehouseLogo;
    }
    if (data.termsAndConditions !== undefined) {
      warehouse.termsAndConditions = data.termsAndConditions;
    }
    if (data.sameStackLayoutPerFloor !== undefined) {
      warehouse.sameStackLayoutPerFloor = data.sameStackLayoutPerFloor;
    }
    if (data.receiptConfig !== undefined) {
      // Validate against existing sequences
      for (const type of ['inward', 'outward', 'invoice'] as const) {
        const config = data.receiptConfig[type];
        const existingConfig = warehouse.receiptConfig?.[type];

        // Only validate if the starting number has actually been changed
        if (config && (!existingConfig || Number(config.startingNumber) !== Number(existingConfig.startingNumber))) {
          const sequences = await ReceiptSequence.find({ 
            warehouseId: new mongoose.Types.ObjectId(id), 
            type: type.toUpperCase() as "INWARD" | "OUTWARD" | "INVOICE"
          });
          for (const seq of sequences) {
            // Prevent lowering sequence if we are switching to global or staying same
            if (config.startingNumber <= seq.lastNumber) {
              return { success: false, error: `Cannot lower starting number for ${type}. Current last number is ${seq.lastNumber}.` };
            }
          }
        }
      }
      warehouse.receiptConfig = data.receiptConfig;
      warehouse.markModified('receiptConfig');
    }
    if (data.bufferCapacity !== undefined) warehouse.bufferCapacity = data.bufferCapacity;
    if ((data.chambers && Array.isArray(data.chambers)) || data.floorCustomNames || (data.floorNames && Array.isArray(data.floorNames))) {
      warehouse.chambers.forEach((chamber: any, index: number) => {
        const cNo = chamber.chamberNo || (index + 1);
        const incomingChamber = data.chambers?.[index];
        if (incomingChamber?.name && incomingChamber.name.trim() !== '') {
          chamber.name = incomingChamber.name.trim();
        }
        chamber.floors.forEach((floor: any, fIndex: number) => {
          const fNo = floor.floorNo || (fIndex + 1);
          const incomingFloorName = incomingChamber?.floors?.[fIndex]?.name;
          const customFloorName = data.floorCustomNames?.[`${cNo}-${fNo}`];
          const legacyFloorName = data.floorNames?.[fIndex];

          if (incomingFloorName !== undefined && String(incomingFloorName).trim() !== '') {
            floor.name = String(incomingFloorName).trim();
          } else if (customFloorName !== undefined && String(customFloorName).trim() !== '') {
            floor.name = String(customFloorName).trim();
          } else if (legacyFloorName !== undefined && String(legacyFloorName).trim() !== '') {
            floor.name = String(legacyFloorName).trim();
          }
        });
      });

      const floorNameError = validateUniqueFloorNames(warehouse.chambers);
      if (floorNameError) {
        return { success: false, error: floorNameError };
      }

      warehouse.markModified('chambers');
    }

    if (data.stackCapacity !== undefined) warehouse.stackCapacity = data.stackCapacity;
    if (data.customStackCapacities !== undefined) {
      warehouse.customStackCapacities = data.customStackCapacities;
      warehouse.markModified('customStackCapacities');
    }

    if (data.stackCapacity !== undefined || data.customStackCapacities !== undefined || data.bufferCapacity !== undefined) {
      const reqList: any[] = [];
      warehouse.chambers.forEach((chamber: any, cIdx: number) => {
        const cNo = chamber.chamberNo || (cIdx + 1);
        chamber.floors.forEach((floor: any, fIdx: number) => {
          const fNo = floor.floorNo || (fIdx + 1);
          floor.stacks.forEach((stack: any, sIdx: number) => {
            reqList.push({
              warehouseId: id,
              chamberNo: cNo,
              floorNo: fNo,
              stackNo: stack.stackNo
            });
          });
        });
      });

      const stackStats = await getMultipleStackCapacities(reqList);

      warehouse.chambers.forEach((chamber: any, cIdx: number) => {
        const cNo = chamber.chamberNo || (cIdx + 1);
        chamber.floors.forEach((floor: any, fIdx: number) => {
          const fNo = floor.floorNo || (fIdx + 1);
          floor.stacks.forEach((stack: any, sIdx: number) => {
            const keyByStackNo = `${cNo}-${fNo}-${stack.stackNo}`;
            const keyByIndex = `${cNo}-${fNo}-${sIdx + 1}`;
            
            const customCaps = warehouse.customStackCapacities || {};
            let override: any = undefined;
            if (typeof (customCaps as any).get === 'function') {
               override = (customCaps as any).get(keyByStackNo) !== undefined ? (customCaps as any).get(keyByStackNo) : (customCaps as any).get(keyByIndex);
            } else {
               override = (customCaps as any)[keyByStackNo] !== undefined ? (customCaps as any)[keyByStackNo] : (customCaps as any)[keyByIndex];
            }

            const sCapacity = override !== undefined && Number(override) > 0 ? Number(override) : warehouse.stackCapacity;
            const bCapacity = warehouse.bufferCapacity || 0;

            if (sCapacity !== undefined && Number(sCapacity) > 0) {
               const statKey = `${id}-${cNo}-${fNo}-${stack.stackNo}`;
               const stats = stackStats[statKey];
               const totalUsableCapacity = Number(sCapacity) + Number(bCapacity);
               
               if (stats && stats.occupied > totalUsableCapacity) {
                 throw new Error(`Total Usable Capacity (Stack + Buffer) for Chamber ${chamber.name || cNo}, Floor ${floor.name || fNo}, Stack ${stack.stackNo} cannot be less than the currently occupied quantity (${stats.occupied} KG).`);
               }
               stack.capacity = Number(sCapacity);
            }
          });
        });
      });

      let newTotalCapacity = 0;
      warehouse.chambers.forEach((chamber: any) => {
        chamber.floors.forEach((floor: any) => {
          floor.stacks.forEach((stack: any) => {
            newTotalCapacity += (stack.capacity || 0);
          });
        });
      });
      warehouse.totalCapacity = newTotalCapacity;
    }

    await warehouse.save();

    await logColdActivity({
      actionType: 'UPDATE',
      module: 'Warehouse Master',
      recordId: warehouse._id.toString(),
      description: `Updated warehouse: ${warehouse.name}`,
      previousValue,
      newValue: JSON.parse(JSON.stringify(warehouse)),
      sessionFallback: session
    });

    revalidatePath('/cold/warehouses');
    revalidatePath('/cold/floor-mapping');
    revalidatePath('/cold/inward');
    revalidatePath('/cold/outward');
    revalidatePath('/cold/stock-shifting');
    revalidatePath('/dashboard/warehouses');
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function toggleColdWarehouseStatus(id: string) {
  await connectToDatabase();
  try {
    const session = await requireSession();
    if (!hasPermission(session, 'warehouse', 'edit')) throw new Error('Forbidden: Insufficient permissions');
    
    const warehouse = await ColdWarehouse.findOne({ _id: id, ...getTenantFilter(session), ...getWarehouseFilter(session, '_id') });
    if (!warehouse) {
      throw new Error('Cold Warehouse not found');
    }

    warehouse.status = warehouse.status === 'INACTIVE' ? 'ACTIVE' : 'INACTIVE';
    await warehouse.save();

    await logColdActivity({
      actionType: 'UPDATE',
      module: 'Warehouse Master',
      recordId: warehouse._id.toString(),
      description: `Changed warehouse status to ${warehouse.status}`,
      sessionFallback: session
    });

    revalidatePath('/dashboard/warehouses');
    return { success: true, data: JSON.parse(JSON.stringify(warehouse)) };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function deleteColdWarehouse(id: string) {
  await connectToDatabase();
  try {
    const session = await requireSession();
    if (!hasPermission(session, 'warehouse', 'delete')) throw new Error('Forbidden: Insufficient permissions');

    if (!isAdmin(session)) {
      throw new Error('Only Admin users can delete warehouses.');
    }

    const warehouse = await ColdWarehouse.findById(id);
    if (!warehouse) {
      throw new Error('Cold Warehouse not found');
    }

    const previousValue = JSON.parse(JSON.stringify(warehouse));

    // For now, simple delete, can add checking logic for existing stock later
    await ColdWarehouse.findByIdAndDelete(id);

    await logColdActivity({
      actionType: 'DELETE',
      module: 'Warehouse Master',
      recordId: id,
      description: `Deleted warehouse: ${warehouse.name}`,
      previousValue,
      sessionFallback: session
    });

    revalidatePath('/dashboard/warehouses');
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}
