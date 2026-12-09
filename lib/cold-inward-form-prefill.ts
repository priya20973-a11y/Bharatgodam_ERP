type LocationValue = string | number | null | undefined;

interface WarehouseStack {
  name?: string;
  stackNo?: LocationValue;
}

interface WarehouseFloor {
  name?: string;
  floorNo?: LocationValue;
  stacks?: WarehouseStack[];
}

interface WarehouseChamber {
  name?: string;
  chamberNo?: LocationValue;
  floors?: WarehouseFloor[];
}

interface InwardStackLocation {
  chamberNo?: LocationValue;
  chamberName?: LocationValue;
  floorNo?: LocationValue;
  floorName?: LocationValue;
  stackNo?: LocationValue;
  stackName?: LocationValue;
  [key: string]: unknown;
}

function locationString(value: LocationValue): string {
  return value == null ? '' : String(value).trim();
}

function normalizeLocation(value: string, label: string): string {
  return value.toLowerCase().replace(new RegExp(`^${label}\\s*`, 'i'), '').trim();
}

function matchesLocation(
  savedValue: string,
  candidates: LocationValue[],
  label: string,
): boolean {
  const saved = locationString(savedValue);
  if (!saved) return false;
  const normalizedSaved = normalizeLocation(saved, label);
  return candidates.some((candidate) => {
    const option = locationString(candidate);
    return option !== '' &&
      (option.toLowerCase() === saved.toLowerCase() ||
        normalizeLocation(option, label) === normalizedSaved);
  });
}

export function normalizeInwardStackLocations<T extends InwardStackLocation>(
  stacks: T[],
  warehouse?: { chambers?: WarehouseChamber[] },
): T[] {
  return stacks.map((stack) => {
    const savedChamber = locationString(stack.chamberNo ?? stack.chamberName);
    const chamber = warehouse?.chambers?.find((item) =>
      matchesLocation(savedChamber, [item.chamberNo, item.name], 'chamber'),
    );
    const savedFloor = locationString(stack.floorNo ?? stack.floorName);
    const floor = chamber?.floors?.find((item) =>
      matchesLocation(savedFloor, [item.floorNo, item.name], 'floor'),
    );
    const savedStack = locationString(stack.stackNo ?? stack.stackName);
    const stackOption = floor?.stacks?.find((item) =>
      matchesLocation(savedStack, [item.stackNo, item.name], 'stack'),
    );

    return {
      ...stack,
      chamberNo: chamber
        ? locationString(chamber.name || chamber.chamberNo)
        : savedChamber,
      floorNo: floor
        ? locationString(floor.name || floor.floorNo)
        : savedFloor,
      stackNo: stackOption
        ? locationString(stackOption.stackNo)
        : savedStack,
    };
  });
}
