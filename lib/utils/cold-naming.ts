/**
 * Utilities for formatting Chamber and Floor names consistently across the system.
 * Removes the legacy 'Chamber X' and 'Floor Y' prefixes if custom names are disabled.
 */

export function formatChamberName(name: string | undefined | null, chamberNo?: number | string): string {
  if (name && name.trim().toLowerCase() !== `chamber ${chamberNo}`) {
    return name;
  }
  return `Chamber ${chamberNo || '-'}`;
}

export function formatFloorName(name: string | undefined | null, floorNo?: number | string): string {
  if (name && name.trim().toLowerCase() !== `floor ${floorNo}`) {
    return name;
  }
  return `Floor ${floorNo || '-'}`;
}

export function formatChamberDisplay(name: string | number | undefined | null, chamberNo?: number | string): string {
  if (name === undefined || name === null) return `C${chamberNo || '-'}`;
  const lowerName = String(name).trim().toLowerCase();
  
  const chamberMatch = lowerName.match(/^(?:cchamber|chamber)\s+(\d+)$/);
  if (chamberMatch) {
    return `C${chamberMatch[1]}`;
  }
  
  return String(name);
}

export function formatFloorDisplay(name: string | number | undefined | null, floorNo?: number | string): string {
  if (name === undefined || name === null || String(name).trim() === '') {
    return `F${floorNo || '-'}`;
  }
  const lowerName = String(name).trim().toLowerCase();
  
  const floorMatch = lowerName.match(/^floor\s+(\d+)$/);
  if (floorMatch) {
    return `F${floorMatch[1]}`;
  }
  
  if (lowerName === String(floorNo).trim().toLowerCase()) {
    return `F${floorNo}`;
  }
  
  return String(name).trim();
}

export function normalizeChamberIdentifier(
  name?: string | number | null,
  chamberNo?: number | string | null
): string {
  const raw =
    name !== undefined && name !== null && String(name).trim() !== ''
      ? String(name)
      : chamberNo !== undefined && chamberNo !== null
        ? String(chamberNo)
        : '';
  return raw.trim().replace(/^chamber\s+/i, '').trim().toLowerCase();
}

export function isSameColdStack(a: any, b: any): boolean {
  if (!a || !b) return false;

  const hasChamberNoA = a.chamberNo !== undefined && a.chamberNo !== null && String(a.chamberNo).trim() !== '';
  const hasChamberNoB = b.chamberNo !== undefined && b.chamberNo !== null && String(b.chamberNo).trim() !== '';
  const normNameA = normalizeChamberIdentifier(a.chamberName, a.chamberNo);
  const normNameB = normalizeChamberIdentifier(b.chamberName, b.chamberNo);

  let chamberMatch = false;
  if (hasChamberNoA && hasChamberNoB && Number(a.chamberNo) === Number(b.chamberNo)) {
    chamberMatch = true;
  } else if (normNameA && normNameB && normNameA === normNameB) {
    chamberMatch = true;
  } else if (hasChamberNoA && normNameB && String(a.chamberNo).trim().toLowerCase() === normNameB) {
    chamberMatch = true;
  } else if (hasChamberNoB && normNameA && String(b.chamberNo).trim().toLowerCase() === normNameA) {
    chamberMatch = true;
  }
  if (!chamberMatch) return false;

  const fA = a.floorNo ?? a.floorName;
  const fB = b.floorNo ?? b.floorName;
  if (fA === undefined || fA === null || fB === undefined || fB === null) return false;
  if (String(fA).replace(/^floor\s+/i, '').trim().toLowerCase() !== String(fB).replace(/^floor\s+/i, '').trim().toLowerCase()) {
    return false;
  }

  const sA = a.stackNo ?? a.stackName;
  const sB = b.stackNo ?? b.stackName;
  if (sA === undefined || sA === null || sB === undefined || sB === null) return false;
  if (String(sA).replace(/^stack\s+/i, '').trim().toLowerCase() !== String(sB).replace(/^stack\s+/i, '').trim().toLowerCase()) {
    return false;
  }

  return true;
}

const roundTwoDecimals = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

export function calculateRemainingInwardStock(
  inward: any,
  outwards: any[] = [],
  selfTransfers: any[] = [],
  options?: { isWarehouse?: boolean; pledgedQty?: number }
) {
  let totalOutwardKg = 0;
  let totalOutwardBags = 0;
  let totalOutwardJin = 0;
  let totalOutwardMixed = 0;

  outwards.forEach((o: any) => {
    totalOutwardKg += Number(o.quantityKg) || 0;
    totalOutwardBags += Number(o.bagsCount) || 0;
    totalOutwardJin += Number(o.jin) || 0;
    totalOutwardMixed += Number(o.mixed) || 0;
  });

  let totalTransferKg = 0;
  let totalTransferBags = 0;
  selfTransfers.forEach((t: any) => {
    totalTransferKg += Number(t.quantityKg) || 0;
    totalTransferBags += Number(t.bagsCount) || 0;
  });

  const physicalRemainingKg = Math.max(
    0,
    roundTwoDecimals((Number(inward.quantityKg) || 0) - totalOutwardKg - totalTransferKg)
  );
  const physicalRemainingBags = Math.max(
    0,
    (Number(inward.bagsCount) || 0) - totalOutwardBags - totalTransferBags
  );
  const remainingJin = Math.max(0, (Number(inward.jin) || 0) - totalOutwardJin);
  const remainingMixed = Math.max(0, (Number(inward.mixed) || 0) - totalOutwardMixed);

  const rawAllocations: any[] = Array.isArray(inward.stackAllocations) ? inward.stackAllocations : [];
  const mergedAllocations: any[] = [];

  rawAllocations.forEach((alloc: any) => {
    if (options?.isWarehouse === true && alloc.stockType !== 'Purchase') return;
    if (options?.isWarehouse === false && alloc.stockType === 'Purchase') return;

    const existing = mergedAllocations.find((m) => isSameColdStack(m, alloc));
    if (existing) {
      existing.allocatedWeight += Number(alloc.allocatedWeight) || 0;
      existing.bagsCount += Number(alloc.bagsCount) || 0;
    } else {
      mergedAllocations.push({
        chamberName: alloc.chamberName,
        chamberNo: alloc.chamberNo,
        floorName: alloc.floorName,
        floorNo: alloc.floorNo,
        stackName: alloc.stackName,
        stackNo: alloc.stackNo,
        allocatedWeight: Number(alloc.allocatedWeight) || 0,
        bagsCount: Number(alloc.bagsCount) || 0,
      });
    }
  });

  let remainingPledgeToDeduct = Number(options?.pledgedQty) || 0;
  let totalAvailableQty = 0;
  let totalAvailableBags = 0;
  const availableAllocations: any[] = [];

  mergedAllocations.forEach((alloc) => {
    let stackOutKg = 0;
    let stackOutBags = 0;
    outwards.forEach((o: any) => {
      if (isSameColdStack(o, alloc)) {
        stackOutKg += Number(o.quantityKg) || 0;
        stackOutBags += Number(o.bagsCount) || 0;
      }
    });

    let stackTransKg = 0;
    let stackTransBags = 0;
    selfTransfers.forEach((t: any) => {
      (t.stackAllocations || []).forEach((tAlloc: any) => {
        if (isSameColdStack(tAlloc, alloc)) {
          stackTransKg += Number(tAlloc.allocatedWeight) || 0;
          stackTransBags += Number(tAlloc.bagsCount) || 0;
        }
      });
    });

    const rawAvailableQty = Math.max(0, roundTwoDecimals(alloc.allocatedWeight - stackOutKg - stackTransKg));
    let availableQty = rawAvailableQty;

    if (remainingPledgeToDeduct > 0) {
      if (availableQty >= remainingPledgeToDeduct) {
        availableQty = roundTwoDecimals(availableQty - remainingPledgeToDeduct);
        remainingPledgeToDeduct = 0;
      } else {
        remainingPledgeToDeduct = roundTwoDecimals(remainingPledgeToDeduct - availableQty);
        availableQty = 0;
      }
    }

    const availableBags = Math.max(0, alloc.bagsCount - stackOutBags - stackTransBags);

    if (availableQty > 0) {
      totalAvailableQty = roundTwoDecimals(totalAvailableQty + availableQty);
      totalAvailableBags += availableBags;

      let finalChamberName = alloc.chamberName;
      let finalFloorName = formatFloorName(alloc.floorName, alloc.floorNo);
      let finalStackName = alloc.stackName || `Stack ${alloc.stackNo}`;

      if (inward.warehouseId && inward.warehouseId.chambers) {
        const chamber = inward.warehouseId.chambers.find(
          (c: any) =>
            normalizeChamberIdentifier(c.name, c.chamberNo) ===
            normalizeChamberIdentifier(alloc.chamberName, alloc.chamberNo)
        );
        if (chamber) {
          finalChamberName = chamber.name || finalChamberName;
          const floor = chamber.floors?.find((f: any) => f.floorNo === alloc.floorNo);
          if (floor) {
            finalFloorName = floor.name || finalFloorName;
            const stack = floor.stacks?.find((s: any) => s.stackNo === alloc.stackNo);
            if (stack) {
              finalStackName = stack.name || finalStackName;
            }
          }
        }
      }

      availableAllocations.push({
        chamberName: finalChamberName,
        chamberNo: alloc.chamberNo,
        floorName: finalFloorName,
        floorNo: alloc.floorNo,
        stackName: finalStackName,
        stackNo: alloc.stackNo,
        allocatedWeight: alloc.allocatedWeight,
        originalBagsCount: alloc.bagsCount,
        bagsCount: availableBags,
        availableQty,
      });
    }
  });

  if (mergedAllocations.length === 0 && rawAllocations.length === 0) {
    totalAvailableQty = Math.max(0, roundTwoDecimals(physicalRemainingKg - remainingPledgeToDeduct));
    totalAvailableBags = physicalRemainingBags;
  }

  return {
    totalOutwardKg,
    totalOutwardBags,
    totalOutwardJin,
    totalOutwardMixed,
    totalTransferKg,
    totalTransferBags,
    physicalRemainingKg,
    physicalRemainingBags,
    remainingJin,
    remainingMixed,
    availableQty: totalAvailableQty,
    availableBags: totalAvailableBags,
    availableAllocations,
  };
}
