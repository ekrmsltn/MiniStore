import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockUser, resetEnv, setupEnv } from './helpers';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe('User service concurrent updates', () => {
  let users: ReturnType<typeof createMockUser>[];
  let index: {
    getUserByTelegramId: ReturnType<typeof vi.fn>;
    updateEntity: ReturnType<typeof vi.fn>;
    saveEntity: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    setupEnv();
    vi.resetModules();
    users = [
      createMockUser({
        role: 'admin',
        permissions: ['upload_resources'],
      }),
    ];
    index = {
      getUserByTelegramId: vi.fn((telegramId: number) =>
        users.find((user) => user.telegramId === telegramId),
      ),
      updateEntity: vi.fn(async (entity: ReturnType<typeof createMockUser>) => {
        const userIndex = users.findIndex((user) => user.id === entity.id);
        users[userIndex] = entity;
      }),
      saveEntity: vi.fn().mockResolvedValue(undefined),
    };
    vi.doMock('../telegram/index', () => ({ index }));
  });

  afterAll(() => {
    resetEnv();
  });

  it('preserves concurrent additions to different favorites', async () => {
    const firstWriteStarted = deferred();
    const releaseFirstWrite = deferred();
    index.updateEntity.mockImplementationOnce(async (entity: ReturnType<typeof createMockUser>) => {
      firstWriteStarted.resolve();
      await releaseFirstWrite.promise;
      users[0] = entity;
    });
    const { addFavorite } = await import('../services/users');

    const updates = Promise.all([
      addFavorite(12345, 'resource:first'),
      addFavorite(12345, 'resource:second'),
    ]);
    await firstWriteStarted.promise;
    releaseFirstWrite.resolve();
    await updates;

    expect(users[0].favorites).toEqual(['resource:first', 'resource:second']);
  });

  it('preserves concurrent changes to different admin permissions', async () => {
    const firstWriteStarted = deferred();
    const releaseFirstWrite = deferred();
    index.updateEntity.mockImplementationOnce(async (entity: ReturnType<typeof createMockUser>) => {
      firstWriteStarted.resolve();
      await releaseFirstWrite.promise;
      users[0] = entity;
    });
    const { toggleUserPermission } = await import('../services/users');

    const updates = Promise.all([
      toggleUserPermission(12345, 'manage_folders', 1),
      toggleUserPermission(12345, 'manage_users', 1),
    ]);
    await firstWriteStarted.promise;
    releaseFirstWrite.resolve();
    await updates;

    expect(users[0].permissions).toEqual(['upload_resources', 'manage_folders', 'manage_users']);
  });
});
