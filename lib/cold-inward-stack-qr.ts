export type InwardStackEntryMode = 'MANUAL' | 'SCAN_QR';

interface StackQrRecord {
  name?: string;
  chamberNo?: string | number;
  floorNo?: string | number;
  stackNo?: string | number;
  floors?: StackQrRecord[];
  stacks?: StackQrRecord[];
}

export interface StackQrWarehouse {
  _id?: string | number;
  warehouseId?: string;
  name?: string;
  chambers?: StackQrRecord[];
}

type StackQrResolution =
  | {
    success: true;
    chamberNo: string;
    floorNo: string;
    stackNo: string;
    chamberLabel: string;
    floorLabel: string;
    stackLabel: string;
  }
  | { success: false; error: string };

function normalizedLocation(value: string, prefix: string): string {
  return value.trim().toLowerCase().replace(new RegExp(`^${prefix}\\s*`, 'i'), '').trim();
}

export function resolveColdInwardStackQr(
  scannedText: string,
  warehouse: StackQrWarehouse,
): StackQrResolution {
  const trimmed = scannedText.trim();
  let parsedWarehouseId: string | undefined;
  let parsedChamber = '';
  let parsedFloor = '';
  let parsedStack = '';

  try {
    if (/Chamber\s*:/i.test(trimmed) || /Floor\s*:/i.test(trimmed) || /Stack\s*:/i.test(trimmed)) {
      parsedChamber = trimmed.match(/Chamber\s*:\s*([^|,;\n]+)/i)?.[1].trim() || '';
      parsedFloor = trimmed.match(/Floor\s*:\s*([^|,;\n]+)/i)?.[1].trim() || '';
      parsedStack = trimmed.match(/Stack\s*:\s*([^|,;\n]+)/i)?.[1].trim() || '';
      parsedWarehouseId = trimmed.match(/(?:Warehouse|WH|WhId)\s*:\s*([^|,;\n]+)/i)?.[1].trim();
    } else if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      const json = JSON.parse(trimmed);
      parsedWarehouseId = String(json.warehouseId || json.wId || json.warehouse || '') || undefined;
      parsedChamber = String(json.chamberName || json.chamberNo || json.chamber || '');
      parsedFloor = String(json.floorName || json.floorNo || json.floor || '');
      parsedStack = String(json.stackName || json.stackNo || json.stack || '');
    } else if (trimmed.includes('/cold/stack/')) {
      const parts = trimmed.split('/cold/stack/')[1]?.split('/');
      if (parts && parts.length >= 4) {
        parsedWarehouseId = decodeURIComponent(parts[0]);
        parsedChamber = decodeURIComponent(parts[1]);
        parsedFloor = decodeURIComponent(parts[2]);
        parsedStack = decodeURIComponent(parts[3]);
      }
    } else {
      const parts = trimmed.split(/[\/|]/);
      if (parts.length >= 4) {
        parsedWarehouseId = parts[0].trim();
        parsedChamber = parts[1].trim();
        parsedFloor = parts[2].trim();
        parsedStack = parts[3].trim();
      } else if (parts.length === 3) {
        parsedChamber = parts[0].trim();
        parsedFloor = parts[1].trim();
        parsedStack = parts[2].trim();
      }
    }
  } catch (error) {
    console.error('Failed to parse stack QR:', error);
  }

  if (!parsedChamber || !parsedFloor || !parsedStack) {
    return {
      success: false,
      error: 'Invalid Stack QR code format. QR must contain Chamber, Floor, and Stack details.',
    };
  }

  if (parsedWarehouseId) {
    const warehouseMatches =
      String(warehouse._id || '') === parsedWarehouseId ||
      Boolean(warehouse.warehouseId && warehouse.warehouseId.toLowerCase() === parsedWarehouseId.toLowerCase()) ||
      Boolean(warehouse.name && warehouse.name.toLowerCase() === parsedWarehouseId.toLowerCase());
    if (!warehouseMatches) {
      return {
        success: false,
        error: `Invalid QR: Belongs to warehouse "${parsedWarehouseId}". Currently selected warehouse is "${warehouse.name}".`,
      };
    }
  }

  const chamberSearch = normalizedLocation(parsedChamber, 'chamber');
  const chamber = warehouse.chambers?.find((item) => {
    const name = (item.name || '').trim().toLowerCase();
    const number = item.chamberNo === undefined ? '' : String(item.chamberNo);
    return name === parsedChamber.trim().toLowerCase() ||
      number === parsedChamber.trim().toLowerCase() ||
      normalizedLocation(name, 'chamber') === chamberSearch ||
      number === chamberSearch;
  });
  if (!chamber) {
    return {
      success: false,
      error: `Chamber "${parsedChamber}" not found in warehouse "${warehouse.name}".`,
    };
  }

  const floorSearch = normalizedLocation(parsedFloor, 'floor');
  const floor = chamber.floors?.find((item) => {
    const name = (item.name || '').trim().toLowerCase();
    const number = item.floorNo === undefined ? '' : String(item.floorNo);
    return name === parsedFloor.trim().toLowerCase() ||
      number === parsedFloor.trim().toLowerCase() ||
      normalizedLocation(name, 'floor') === floorSearch ||
      number === floorSearch;
  });
  if (!floor) {
    return {
      success: false,
      error: `Floor "${parsedFloor}" not found in Chamber "${chamber.name || chamber.chamberNo}".`,
    };
  }

  const stackSearch = normalizedLocation(parsedStack, 'stack');
  const stack = floor.stacks?.find((item) => {
    const name = (item.name || '').trim().toLowerCase();
    const number = item.stackNo === undefined ? '' : String(item.stackNo);
    return name === parsedStack.trim().toLowerCase() ||
      number === parsedStack.trim().toLowerCase() ||
      normalizedLocation(name, 'stack') === stackSearch ||
      number === stackSearch;
  });
  if (!stack) {
    return {
      success: false,
      error: `Stack "${parsedStack}" not found on Floor "${floor.name || floor.floorNo}".`,
    };
  }

  return {
    success: true,
    chamberNo: String(chamber.name || chamber.chamberNo),
    floorNo: String(floor.name || floor.floorNo),
    stackNo: String(stack.stackNo),
    chamberLabel: String(chamber.name || chamber.chamberNo),
    floorLabel: String(floor.name || floor.floorNo),
    stackLabel: String(stack.stackNo),
  };
}

export function getInwardStackEntryMode(payload: unknown): InwardStackEntryMode {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'MANUAL';
  const record = payload as Record<string, unknown>;
  if (record.stackEntryMode === 'SCAN_QR' || record.stackEntryMode === 'MANUAL') {
    return record.stackEntryMode;
  }

  const clients = Array.isArray(record.clients) ? record.clients : [];
  return clients.some((client) => {
    if (!client || typeof client !== 'object' || Array.isArray(client)) return false;
    const stacks = (client as Record<string, unknown>).stacks;
    return Array.isArray(stacks) && stacks.some((stack) =>
      !!stack &&
      typeof stack === 'object' &&
      !Array.isArray(stack) &&
      typeof (stack as Record<string, unknown>).stackQrText === 'string' &&
      Boolean((stack as Record<string, unknown>).stackQrText),
    );
  }) ? 'SCAN_QR' : 'MANUAL';
}
