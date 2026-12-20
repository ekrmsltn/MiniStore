import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Pool, type PoolClient, type PoolConfig, type QueryResult } from 'pg';
import { loadConfig } from '../config';
import type {
  AssistantUsageEntity,
  AuditEntity,
  Entity,
  FolderEntity,
  ResourceEntity,
  ResourceVersionEntity,
  SessionEntity,
  UserEntity,
} from '../models';

const config = loadConfig();

function getDatabaseUrlWithoutSslOverrides(connectionString: string): string {
  const url = new URL(connectionString);
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('ssl') || key.toLowerCase() === 'uselibpqcompat') {
      url.searchParams.delete(key);
    }
  }
  return url.toString();
}

const poolConfig: PoolConfig = config.databaseUrl
  ? {
      connectionString: getDatabaseUrlWithoutSslOverrides(config.databaseUrl),
      ssl: config.databaseSsl ? { rejectUnauthorized: true } : false,
    }
  : {
      host: config.databaseHost ?? undefined,
      port: config.databasePort,
      database: config.databaseName ?? undefined,
      user: config.databaseUser ?? undefined,
      password: config.databasePassword ?? undefined,
      ssl: config.databaseSsl ? { rejectUnauthorized: true } : false,
    };
const pool = new Pool({ ...poolConfig, max: 10, idleTimeoutMillis: 30_000 });

let initialization: Promise<void> | undefined;

async function loadSchema(): Promise<string> {
  const candidates = [
    path.resolve(process.cwd(), 'database/schema.sql'),
    path.resolve(__dirname, 'schema.sql'),
    path.resolve(__dirname, '../../database/schema.sql'),
  ];
  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      return await readFile(candidate, 'utf8');
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error('PostgreSQL schema file is missing from this installation', {
    cause: lastError,
  });
}

export async function initializeDatabase(): Promise<void> {
  if (!initialization) {
    initialization = (async () => {
      let client: PoolClient | undefined;
      try {
        const schema = await loadSchema();
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query(schema);
        const result = await client.query<{ version: number }>(
          'SELECT MAX(version) AS version FROM ministore_schema_migrations',
        );
        if (Number(result.rows[0]?.version) !== 1) {
          throw new Error('Unsupported PostgreSQL schema version');
        }
        await client.query('COMMIT');
      } catch (error) {
        if (client) {
          try {
            await client.query('ROLLBACK');
          } catch (rollbackError) {
            throw new AggregateError(
              [error, rollbackError],
              'PostgreSQL schema initialization and rollback both failed',
            );
          }
        }
        initialization = undefined;
        throw error;
      } finally {
        client?.release();
      }
    })();
  }
  return initialization;
}

function getTimes(entity: Entity): [string, string] {
  return [entity.createdAt, entity.updatedAt];
}

function getUpsertQuery(
  entity: Entity,
  ignoreConflict = false,
): { text: string; values: unknown[] } {
  const payload = JSON.stringify(entity);
  const [createdAt, updatedAt] = getTimes(entity);
  const conflict = (columns: string) =>
    ignoreConflict ? 'ON CONFLICT DO NOTHING' : `ON CONFLICT (entity_id) DO UPDATE SET ${columns}`;

  switch (entity.type) {
    case 'user': {
      const user = entity as UserEntity;
      const update = `telegram_id = EXCLUDED.telegram_id, payload = EXCLUDED.payload,
        created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at`;
      return {
        text: `INSERT INTO ministore_users
          (entity_id, telegram_id, payload, created_at, updated_at)
          VALUES ($1, $2, $3::jsonb, $4, $5) ${conflict(update)}`,
        values: [user.id, user.telegramId, payload, createdAt, updatedAt],
      };
    }
    case 'folder': {
      const folder = entity as FolderEntity;
      const update = `parent_id = EXCLUDED.parent_id, is_deleted = EXCLUDED.is_deleted,
        deleted_at = EXCLUDED.deleted_at, deletion_batch_id = EXCLUDED.deletion_batch_id,
        payload = EXCLUDED.payload, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at`;
      return {
        text: `INSERT INTO ministore_folders
          (entity_id, parent_id, is_deleted, deleted_at, deletion_batch_id, payload, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8) ${conflict(update)}`,
        values: [
          folder.id,
          folder.parentId,
          folder.isDeleted,
          folder.deletedAt,
          folder.deletionBatchId ?? null,
          payload,
          createdAt,
          updatedAt,
        ],
      };
    }
    case 'resource': {
      const resource = entity as ResourceEntity;
      const update = `folder_id = EXCLUDED.folder_id, storage_file_id = EXCLUDED.storage_file_id,
        is_deleted = EXCLUDED.is_deleted, payload = EXCLUDED.payload,
        created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at`;
      return {
        text: `INSERT INTO ministore_resources
          (entity_id, folder_id, storage_file_id, is_deleted, payload, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7) ${conflict(update)}`,
        values: [
          resource.id,
          resource.folderId,
          resource.storageFileId,
          resource.isDeleted,
          payload,
          createdAt,
          updatedAt,
        ],
      };
    }
    case 'resource_version': {
      const version = entity as ResourceVersionEntity;
      const update = `resource_id = EXCLUDED.resource_id, version = EXCLUDED.version,
        storage_file_id = EXCLUDED.storage_file_id, is_deleted = EXCLUDED.is_deleted,
        payload = EXCLUDED.payload, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at`;
      return {
        text: `INSERT INTO ministore_resource_versions
          (entity_id, resource_id, version, storage_file_id, is_deleted, payload, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8) ${conflict(update)}`,
        values: [
          version.id,
          version.resourceId,
          version.version,
          version.storageFileId,
          version.isDeleted === true,
          payload,
          createdAt,
          updatedAt,
        ],
      };
    }
    case 'audit': {
      const audit = entity as AuditEntity;
      const update = `actor_id = EXCLUDED.actor_id, action = EXCLUDED.action,
        target_id = EXCLUDED.target_id, occurred_at = EXCLUDED.occurred_at,
        payload = EXCLUDED.payload, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at`;
      return {
        text: `INSERT INTO ministore_audits
          (entity_id, actor_id, action, target_id, occurred_at, payload, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8) ${conflict(update)}`,
        values: [
          audit.id,
          audit.actorId,
          audit.action,
          audit.targetId,
          audit.timestamp,
          payload,
          createdAt,
          updatedAt,
        ],
      };
    }
    case 'assistant_usage': {
      const usage = entity as AssistantUsageEntity;
      const update = `telegram_id = EXCLUDED.telegram_id, window_started_at = EXCLUDED.window_started_at,
        payload = EXCLUDED.payload, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at`;
      return {
        text: `INSERT INTO ministore_assistant_usage
          (entity_id, telegram_id, window_started_at, payload, created_at, updated_at)
          VALUES ($1, $2, $3, $4::jsonb, $5, $6) ${conflict(update)}`,
        values: [
          usage.id,
          usage.telegramId,
          usage.windowStartedAt ?? null,
          payload,
          createdAt,
          updatedAt,
        ],
      };
    }
    case 'session': {
      const session = entity as SessionEntity;
      const update = `telegram_id = EXCLUDED.telegram_id, expires_at = EXCLUDED.expires_at,
        revoked = EXCLUDED.revoked, payload = EXCLUDED.payload,
        created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at`;
      return {
        text: `INSERT INTO ministore_legacy_sessions
          (entity_id, telegram_id, expires_at, revoked, payload, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7) ${conflict(update)}`,
        values: [
          session.id,
          session.telegramId,
          session.expiresAt,
          session.revoked,
          payload,
          createdAt,
          updatedAt,
        ],
      };
    }
  }
}

async function persistEntity(
  entity: Entity,
  executor: Pool | PoolClient = pool,
  ignoreConflict = false,
): Promise<QueryResult> {
  const query = getUpsertQuery(entity, ignoreConflict);
  return executor.query(query.text, query.values);
}

export async function getAllEntities(): Promise<Entity[]> {
  await initializeDatabase();
  return getEntitiesWithIds(pool);
}

async function getEntitiesWithIds(executor: Pool | PoolClient): Promise<Entity[]> {
  const result = await executor.query<{ payload: Entity }>(`
    SELECT payload FROM ministore_users
    UNION ALL SELECT payload FROM ministore_folders
    UNION ALL SELECT payload FROM ministore_resources
    UNION ALL SELECT payload FROM ministore_resource_versions
    UNION ALL SELECT payload FROM ministore_audits
    UNION ALL SELECT payload FROM ministore_assistant_usage
    UNION ALL SELECT payload FROM ministore_legacy_sessions
  `);
  return result.rows.map(({ payload }) => payload);
}

export async function saveEntity(entity: Entity): Promise<void> {
  await initializeDatabase();
  await persistEntity(entity);
}

export async function updateEntity(entity: Entity): Promise<void> {
  await initializeDatabase();
  const result = await persistEntity(entity);
  if (result.rowCount !== 1) throw new Error(`Entity ${entity.id} was not updated`);
}

export async function updateEntities(entities: Entity[]): Promise<void> {
  if (entities.length === 0) return;
  await initializeDatabase();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    for (const entity of entities) {
      const result = await persistEntity(entity, client);
      if (result.rowCount !== 1) throw new Error(`Entity ${entity.id} was not updated`);
    }
    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'Entity updates and rollback both failed');
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteEntity(entity: Entity): Promise<void> {
  await initializeDatabase();
  const tableByType = {
    user: 'ministore_users',
    folder: 'ministore_folders',
    resource: 'ministore_resources',
    resource_version: 'ministore_resource_versions',
    audit: 'ministore_audits',
    assistant_usage: 'ministore_assistant_usage',
    session: 'ministore_legacy_sessions',
  } satisfies Record<Entity['type'], string>;
  const result = await pool.query(`DELETE FROM ${tableByType[entity.type]} WHERE entity_id = $1`, [
    entity.id,
  ]);
  if (result.rowCount !== 1) throw new Error(`Entity ${entity.id} was not deleted`);
}

export async function importEntities(
  entities: Entity[],
): Promise<{ imported: number; unchanged: number }> {
  await initializeDatabase();
  const entitiesById = new Map(entities.map((entity) => [entity.id, entity]));
  const uniqueEntities = [...entitiesById.values()];
  const client = await pool.connect();
  let imported = 0;
  let unchanged = 0;

  try {
    await client.query('BEGIN');
    await client.query('SET CONSTRAINTS ALL DEFERRED');
    for (const entity of uniqueEntities) {
      const result = await persistEntity(entity, client, true);
      if (result.rowCount === 1) {
        imported += 1;
        continue;
      }
      const tableByType = {
        user: 'ministore_users',
        folder: 'ministore_folders',
        resource: 'ministore_resources',
        resource_version: 'ministore_resource_versions',
        audit: 'ministore_audits',
        assistant_usage: 'ministore_assistant_usage',
        session: 'ministore_legacy_sessions',
      } satisfies Record<Entity['type'], string>;
      const existing = await client.query<{ matches: boolean }>(
        `SELECT payload = $2::jsonb AS matches FROM ${tableByType[entity.type]} WHERE entity_id = $1`,
        [entity.id, JSON.stringify(entity)],
      );
      if (existing.rows[0]?.matches !== true) {
        throw new Error(
          `Import conflict for existing entity ${entity.id}; database data was not overwritten`,
        );
      }
      unchanged += 1;
    }
    const storedEntities = await getEntitiesWithIds(client);
    const storedById = new Map(storedEntities.map((entity) => [entity.id, entity]));
    if (
      storedEntities.length !== entitiesById.size ||
      storedById.size !== entitiesById.size ||
      [...entitiesById].some(([id, entity]) => !isDeepStrictEqual(storedById.get(id), entity))
    ) {
      throw new Error(
        'Database contents do not exactly match the Management Channel import; transaction rolled back',
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        'Management import and rollback both failed',
      );
    }
    throw error;
  } finally {
    client.release();
  }

  return { imported, unchanged };
}

export async function closeDatabase(): Promise<void> {
  await pool.end();
}
