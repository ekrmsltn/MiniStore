import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockResource, createMockUser, resetEnv, setupEnv } from './helpers';

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  query: vi.fn(),
  release: vi.fn(),
  end: vi.fn(),
  poolConfig: undefined as unknown,
}));

vi.mock('pg', () => ({
  Pool: class {
    constructor(config: unknown) {
      mocks.poolConfig = config;
    }

    connect = mocks.connect;
    query = mocks.query;
    end = mocks.end;
  },
}));

describe('PostgreSQL persistence', () => {
  beforeEach(() => {
    setupEnv();
    vi.resetModules();
    vi.clearAllMocks();
    mocks.connect.mockResolvedValue({
      query: mocks.query,
      release: mocks.release,
    });
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('MAX(version)')) return { rows: [{ version: 1 }], rowCount: 1 };
      if (sql.startsWith('INSERT INTO')) return { rows: [], rowCount: 1 };
      if (sql.includes('SELECT payload FROM')) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    });
  });

  afterAll(() => resetEnv());

  it('initializes the schema and preserves exact storage references in entity payloads', async () => {
    const { initializeDatabase, saveEntity } = await import('../database/postgres');
    const resource = createMockResource();

    await initializeDatabase();
    await saveEntity(resource);

    expect(mocks.query).toHaveBeenCalledWith(
      expect.stringContaining('CREATE TABLE IF NOT EXISTS ministore_resources'),
    );
    expect(mocks.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ministore_resources'),
      expect.arrayContaining([resource.id, resource.folderId, resource.storageFileId]),
    );
    const insertCall = mocks.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO ministore_resources'),
    );
    expect(JSON.parse(String(insertCall?.[1]?.[4]))).toEqual(resource);
    expect(resource.storageMessageId).toBe(42);
  });

  it('prevents DATABASE_URL SSL parameters from overriding strict TLS settings', async () => {
    process.env.DATABASE_SSL = 'true';
    process.env.DATABASE_URL =
      'postgresql://ministore:test-password@localhost:5432/ministore_test?sslmode=disable&sslrootcert=%2Ftmp%2Funtrusted.crt&application_name=ministore-test';
    vi.resetModules();

    await import('../database/postgres');

    const config = mocks.poolConfig as {
      connectionString: string;
      ssl: { rejectUnauthorized: boolean };
    };
    expect(config.ssl).toEqual({ rejectUnauthorized: true });
    expect(config.connectionString).not.toMatch(/ssl(?:mode|rootcert)/i);
    expect(new URL(config.connectionString).searchParams.get('application_name')).toBe(
      'ministore-test',
    );
  });

  it('imports all entities in one transaction without modifying the source', async () => {
    const user = createMockUser();
    const resource = createMockResource();
    const stored = [user, resource];
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('MAX(version)')) return { rows: [{ version: 1 }], rowCount: 1 };
      if (sql.startsWith('INSERT INTO')) return { rows: [], rowCount: 1 };
      if (sql.includes('SELECT payload FROM')) {
        return { rows: stored.map((payload) => ({ payload })), rowCount: stored.length };
      }
      return { rows: [], rowCount: 0 };
    });
    const { importEntities } = await import('../database/postgres');

    await expect(importEntities(stored)).resolves.toEqual({ imported: 2, unchanged: 0 });
    expect(mocks.query).toHaveBeenCalledWith('BEGIN');
    expect(mocks.query.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(2);
    expect(mocks.query).not.toHaveBeenCalledWith('DELETE FROM ministore_resources');
    expect(resource.storageMessageId).toBe(42);
  });

  it('uses the latest snapshot when the source contains repeated entity IDs', async () => {
    const older = createMockUser({ firstName: 'Earlier' });
    const latest = { ...older, firstName: 'Latest' };
    let imported: unknown;
    mocks.query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('MAX(version)')) return { rows: [{ version: 1 }], rowCount: 1 };
      if (sql.startsWith('INSERT INTO')) {
        imported = JSON.parse(String(values?.[2]));
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('SELECT payload FROM')) {
        return { rows: [{ payload: latest }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const { importEntities } = await import('../database/postgres');

    await expect(importEntities([older, latest])).resolves.toEqual({ imported: 1, unchanged: 0 });
    expect(imported).toEqual(latest);
  });

  it('updates multiple entities in one transaction and rolls back on a failed update', async () => {
    const user = createMockUser();
    const resource = createMockResource();
    let updateCount = 0;
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('MAX(version)')) return { rows: [{ version: 1 }], rowCount: 1 };
      if (sql.startsWith('INSERT INTO')) {
        updateCount += 1;
        if (updateCount === 2) throw new Error('temporary database failure');
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const { updateEntities } = await import('../database/postgres');

    await expect(updateEntities([user, resource])).rejects.toThrow('temporary database failure');

    expect(mocks.query.mock.calls.filter(([sql]) => sql === 'BEGIN')).toHaveLength(2);
    expect(mocks.query.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(1);
    expect(mocks.query.mock.calls.filter(([sql]) => sql === 'ROLLBACK')).toHaveLength(1);
  });

  it('rolls back rather than overwriting pre-existing conflicting database data', async () => {
    const user = createMockUser();
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('MAX(version)')) return { rows: [{ version: 1 }], rowCount: 1 };
      if (sql.startsWith('INSERT INTO')) return { rows: [], rowCount: 0 };
      if (sql.startsWith('SELECT payload =')) return { rows: [{ matches: false }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    const { importEntities } = await import('../database/postgres');

    await expect(importEntities([user])).rejects.toThrow('database data was not overwritten');
    expect(mocks.query).toHaveBeenCalledWith('ROLLBACK');
    expect(mocks.query.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(1);
  });
});
