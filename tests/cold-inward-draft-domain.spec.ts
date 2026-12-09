import { expect, test } from '@playwright/test';
import {
  getDuplicateLotConflictReason,
  groupDraftConflictCandidates,
  normalizeLotNo,
  sumClientLine,
} from '../lib/cold-inward-draft-domain';

test.describe('Cold Inward Draft conflict domain', () => {
  test('ignores empty Lot Nos. and normalizes values for matching', () => {
    expect(normalizeLotNo('  ')).toBeUndefined();
    expect(normalizeLotNo('-')).toBeUndefined();
    expect(normalizeLotNo(' Lot-200 ')).toBe('lot-200');
  });

  test('groups three or more matching Lot Nos. within one scope', () => {
    const candidates = ['draft-a', 'draft-b', 'draft-c'].map((transactionId, index) => ({
      transactionId,
      lineIndex: 0,
      scopeKey: 'user:warehouse:season:client',
      lotNo: 'LOT-200',
      lotNoKey: normalizeLotNo('LOT-200')!,
      version: index + 1,
    }));

    expect(groupDraftConflictCandidates(candidates)).toEqual([{
      scopeKey: 'user:warehouse:season:client',
      lotNo: 'LOT-200',
      lotNoKey: 'lot-200',
      candidates,
    }]);
  });

  test('detects duplicate Lot Nos. across devices in the same uniqueness scope only', () => {
    const sameScope = 'user:warehouse:season:client';
    const first = {
      transactionId: 'draft-device-a',
      lineIndex: 0,
      scopeKey: sameScope,
      lotNo: 'LOT-248',
      lotNoKey: normalizeLotNo('LOT-248')!,
      version: 1,
    };
    const second = {
      transactionId: 'draft-device-b',
      lineIndex: 0,
      scopeKey: sameScope,
      lotNo: ' lot-248 ',
      lotNoKey: normalizeLotNo(' lot-248 ')!,
      version: 1,
    };
    const candidates = [
      first,
      second,
      {
        ...first,
        transactionId: 'draft-different-lot',
        lotNo: 'LOT-249',
        lotNoKey: normalizeLotNo('LOT-249')!,
      },
      {
        ...first,
        transactionId: 'draft-different-scope',
        scopeKey: 'user:other-warehouse:season:client',
      },
    ];

    expect(groupDraftConflictCandidates(candidates)).toEqual([{
      scopeKey: sameScope,
      lotNo: 'LOT-248',
      lotNoKey: 'lot-248',
      candidates: [first, second],
    }]);
  });

  test('describes duplicate Lot No. conflicts and same-draft repeated entries clearly', () => {
    expect(getDuplicateLotConflictReason('248', 2))
      .toBe('Duplicate Lot No. 248 found in multiple drafts.');
    expect(getDuplicateLotConflictReason('248', 1))
      .toBe('Duplicate Lot No. 248 found in multiple entries in one draft.');
  });

  test('merges stack placements and sums quantity and bags while identifying differences', () => {
    const result = sumClientLine(
      {
        grade: 'Large',
        farmerName: 'Farmer A',
        stacks: [{
          chamberName: 'C1',
          floorNo: 1,
          stackNo: 1,
          allocatedWeight: 100,
          allocatedBags: 10,
        }],
      },
      {
        grade: 'Small',
        farmerName: 'Farmer B',
        stacks: [
          {
            chamberName: 'C1',
            floorNo: 1,
            stackNo: 1,
            allocatedWeight: 50,
            allocatedBags: 5,
          },
          {
            chamberName: 'C1',
            floorNo: 1,
            stackNo: 2,
            allocatedWeight: 25,
            allocatedBags: 2,
          },
        ],
      },
    );

    expect(result.merged.stacks).toEqual([
      {
        chamberName: 'C1',
        floorNo: 1,
        stackNo: 1,
        allocatedWeight: 150,
        allocatedBags: 15,
      },
      {
        chamberName: 'C1',
        floorNo: 1,
        stackNo: 2,
        allocatedWeight: 25,
        allocatedBags: 2,
      },
    ]);
    expect(result.differingFields).toEqual(['grade', 'farmerName']);
  });
});
