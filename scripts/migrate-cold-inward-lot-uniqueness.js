require('dotenv').config({ path: '.env.local' });
require('dotenv').config();

const mongoose = require('mongoose');

const uri = process.env.MONGODB_URL || process.env.MONGODB_URI;
const databaseName = process.env.MONGODB_DB;
const collectionName = 'coldinwards';
const indexName = 'unique_cold_inward_lot_scope';

async function main() {
  if (!uri) {
    throw new Error('Set MONGODB_URL or MONGODB_URI before running this migration.');
  }

  await mongoose.connect(uri, databaseName ? { dbName: databaseName } : {});
  const collection = mongoose.connection.db.collection(collectionName);
  const duplicateScopes = await collection.aggregate([
    {
      $addFields: {
        migrationLotNo: {
          $toLower: {
            $trim: { input: { $ifNull: ['$lotNo', ''] } },
          },
        },
        migrationDate: { $ifNull: ['$date', { $ifNull: ['$createdAt', new Date()] }] },
      },
    },
    {
      $addFields: {
        migrationSeason: {
          $dateToString: { format: '%Y', date: '$migrationDate', timezone: 'UTC' },
        },
      },
    },
    {
      $match: {
        migrationLotNo: { $nin: ['', '-'] },
        warehouseId: { $exists: true },
        clientId: { $exists: true },
      },
    },
    {
      $group: {
        _id: {
          warehouseId: '$warehouseId',
          clientId: '$clientId',
          seasonKey: '$migrationSeason',
          lotNoNormalized: '$migrationLotNo',
        },
        count: { $sum: 1 },
      },
    },
    { $match: { count: { $gt: 1 } } },
    { $limit: 21 },
  ]).toArray();

  if (duplicateScopes.length > 0) {
    throw new Error(
      `Found ${duplicateScopes.length === 21 ? 'more than 20' : duplicateScopes.length} duplicate posted Lot No. scopes. Resolve them before creating the unique index.`,
    );
  }

  const cursor = collection.find(
    {
      $or: [
        { lotNoNormalized: { $exists: false } },
        { seasonKey: { $exists: false } },
      ],
    },
    { projection: { _id: 1, lotNo: 1, date: 1, createdAt: 1 } },
  );
  let operations = [];
  for await (const record of cursor) {
    const rawLotNo = typeof record.lotNo === 'string' ? record.lotNo.trim() : '';
    const date = record.date instanceof Date
      ? record.date
      : record.createdAt instanceof Date ? record.createdAt : new Date();
    const normalized = rawLotNo && rawLotNo !== '-'
      ? rawLotNo.toLocaleLowerCase('en-US')
      : null;
    operations.push({
      updateOne: {
        filter: { _id: record._id },
        update: {
          $set: {
            lotNoNormalized: normalized,
            seasonKey: String(date.getUTCFullYear()),
          },
        },
      },
    });
    if (operations.length === 500) {
      await collection.bulkWrite(operations, { ordered: true });
      operations = [];
    }
  }
  if (operations.length > 0) {
    await collection.bulkWrite(operations, { ordered: true });
  }

  await collection.createIndex(
    { warehouseId: 1, clientId: 1, seasonKey: 1, lotNoNormalized: 1 },
    {
      name: indexName,
      unique: true,
      partialFilterExpression: { lotNoNormalized: { $type: 'string' } },
    },
  );
  console.log(`Created ${indexName} on ${collectionName}.`);
}

main()
  .catch((error) => {
    console.error('Cold Inward Lot No. migration failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
