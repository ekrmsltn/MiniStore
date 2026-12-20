import { loadConfig } from './config';
import { closeDatabase, importEntities } from './database/postgres';
import { getAllEntityRecords } from './telegram/management';
import { disconnectMtprotoClient } from './telegram/mtproto';
import logger from './logger';

async function main(): Promise<void> {
  loadConfig({ requireManagementChannel: true });
  const records = await getAllEntityRecords();
  const entities = new Map(records.map(({ entity }) => [entity.id, entity]));
  const result = await importEntities([...entities.values()]);
  const sourceRecordsByType = records.reduce<Record<string, number>>((counts, { entity }) => {
    counts[entity.type] = (counts[entity.type] ?? 0) + 1;
    return counts;
  }, {});
  logger.info({
    sourceRecords: records.length,
    uniqueEntities: entities.size,
    imported: result.imported,
    unchanged: result.unchanged,
    sourceRecordsByType,
    msg: 'Management Channel import completed; source channel was read-only',
  });
}

main()
  .catch((error) => {
    logger.error({
      err: error,
      msg: 'Management Channel import failed',
    });
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await disconnectMtprotoClient();
    } catch (error) {
      logger.error({ err: error, msg: 'Failed to close MTProto connection after import' });
      process.exitCode = 1;
    }
    try {
      await closeDatabase();
    } catch (error) {
      logger.error({ err: error, msg: 'Failed to close PostgreSQL connection after import' });
      process.exitCode = 1;
    }
  });
