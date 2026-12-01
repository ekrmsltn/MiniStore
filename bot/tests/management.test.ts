import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  setupEnv,
  resetEnv,
  createMockFolder,
  createMockResource,
  createMockUser,
} from './helpers';

const mtprotoMocks = vi.hoisted(() => ({
  iterateChannelHistory: vi.fn(),
  getChannelMessage: vi.fn(),
  checkChannelReadAccess: vi.fn(),
  deleteChannelMessage: vi.fn(),
}));

vi.mock('../telegram/mtproto', () => mtprotoMocks);

describe('Management channel persistence', () => {
  beforeEach(() => {
    setupEnv();
    vi.resetModules();
    vi.clearAllMocks();
  });

  afterAll(() => resetEnv());

  it('rebuilds entity records from channel history with their source message IDs', async () => {
    const user = createMockUser();
    mtprotoMocks.iterateChannelHistory.mockImplementation(async function* () {
      yield { id: 8, message: 'New access request from user' };
      yield { id: 9, message: JSON.stringify(user) };
    });
    const { getAllEntityRecords } = await import('../telegram/management');
    await expect(getAllEntityRecords()).resolves.toEqual([{ entity: user, messageId: 9 }]);
  });

  it('accepts legacy resources and folders without visibility metadata', async () => {
    const resource = createMockResource({ folderId: null });
    const folder = createMockFolder();
    mtprotoMocks.iterateChannelHistory.mockImplementation(async function* () {
      yield { id: 20, message: JSON.stringify(resource) };
      yield { id: 21, message: JSON.stringify(folder) };
    });

    const { getAllEntityRecords } = await import('../telegram/management');
    await expect(getAllEntityRecords()).resolves.toEqual([
      { entity: resource, messageId: 20 },
      { entity: folder, messageId: 21 },
    ]);
  });

  it('rejects malformed visibility metadata instead of loading it', async () => {
    const resource = createMockResource({
      folderId: null,
      visibility: { mode: 'custom', userIds: [12345, 12345] },
    });
    mtprotoMocks.iterateChannelHistory.mockImplementation(async function* () {
      yield { id: 22, message: JSON.stringify(resource) };
    });

    const { getAllEntityRecords } = await import('../telegram/management');
    await expect(getAllEntityRecords()).rejects.toThrow('not a valid MiniStore entity');
  });

  it('accepts persistent session records without storing bearer tokens', async () => {
    const session = {
      type: 'session',
      id: `session:${'a'.repeat(64)}`,
      telegramId: 12345,
      expiresAt: Date.now() + 60_000,
      revoked: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    mtprotoMocks.iterateChannelHistory.mockImplementation(async function* () {
      yield { id: 12, message: JSON.stringify(session) };
    });

    const { getAllEntityRecords } = await import('../telegram/management');
    await expect(getAllEntityRecords()).resolves.toEqual([{ entity: session, messageId: 12 }]);
  });

  it('accepts persistent assistant usage windows without storing prompts', async () => {
    const usage = {
      type: 'assistant_usage',
      id: 'assistant_usage:12345',
      telegramId: 12345,
      requestTimestamps: [new Date().toISOString()],
      windowStartedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    mtprotoMocks.iterateChannelHistory.mockImplementation(async function* () {
      yield { id: 14, message: JSON.stringify(usage) };
    });

    const { getAllEntityRecords } = await import('../telegram/management');
    await expect(getAllEntityRecords()).resolves.toEqual([{ entity: usage, messageId: 14 }]);
  });

  it('rejects assistant usage records with an invalid quota window start', async () => {
    mtprotoMocks.iterateChannelHistory.mockImplementation(async function* () {
      yield {
        id: 15,
        message: JSON.stringify({
          type: 'assistant_usage',
          id: 'assistant_usage:12345',
          telegramId: 12345,
          requestTimestamps: [new Date().toISOString()],
          windowStartedAt: 'not-a-date',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }),
      };
    });

    const { getAllEntityRecords } = await import('../telegram/management');
    await expect(getAllEntityRecords()).rejects.toThrow('not a valid MiniStore entity');
  });

  it('restores resource version records from channel history', async () => {
    const version = {
      type: 'resource_version',
      id: 'resource_version:def456-1',
      resourceId: 'resource:def456',
      version: 1,
      fileName: 'document.pdf',
      fileType: 'application/pdf',
      fileSize: 1024,
      storageMessageId: 42,
      storageFileId: 'telegram-file-id',
      uploaderId: 12345,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    mtprotoMocks.iterateChannelHistory.mockImplementation(async function* () {
      yield { id: 13, message: JSON.stringify(version) };
    });

    const { getAllEntityRecords } = await import('../telegram/management');
    await expect(getAllEntityRecords()).resolves.toEqual([{ entity: version, messageId: 13 }]);
  });

  it('accepts soft-deleted version records with a deletion timestamp', async () => {
    const version = {
      type: 'resource_version',
      id: 'resource_version:def456-1',
      resourceId: 'resource:def456',
      version: 1,
      fileName: 'document.pdf',
      fileType: 'application/pdf',
      fileSize: 1024,
      storageMessageId: 42,
      storageFileId: 'telegram-file-id',
      uploaderId: 12345,
      isDeleted: true,
      deletedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    mtprotoMocks.iterateChannelHistory.mockImplementation(async function* () {
      yield { id: 23, message: JSON.stringify(version) };
    });

    const { getAllEntityRecords } = await import('../telegram/management');
    await expect(getAllEntityRecords()).resolves.toEqual([{ entity: version, messageId: 23 }]);
  });

  it('rejects soft-deleted version records without a deletion timestamp', async () => {
    const version = {
      type: 'resource_version',
      id: 'resource_version:def456-1',
      resourceId: 'resource:def456',
      version: 1,
      fileName: 'document.pdf',
      fileType: 'application/pdf',
      fileSize: 1024,
      storageMessageId: 42,
      storageFileId: 'telegram-file-id',
      uploaderId: 12345,
      isDeleted: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    mtprotoMocks.iterateChannelHistory.mockImplementation(async function* () {
      yield { id: 24, message: JSON.stringify(version) };
    });

    const { getAllEntityRecords } = await import('../telegram/management');
    await expect(getAllEntityRecords()).rejects.toThrow('not a valid MiniStore entity');
  });

  it('fails closed on malformed entity-shaped channel messages', async () => {
    mtprotoMocks.iterateChannelHistory.mockImplementation(async function* () {
      yield { id: 10, message: '{"type":"user","id":' };
    });

    const { getAllEntityRecords } = await import('../telegram/management');
    await expect(getAllEntityRecords()).rejects.toThrow('contains malformed entity JSON');
  });

  it('does not silently treat an invalid entity record as a successful read', async () => {
    mtprotoMocks.iterateChannelHistory.mockImplementation(async function* () {
      yield {
        id: 11,
        message: JSON.stringify({ type: 'user', id: 'user:1' }),
      };
    });

    const { getAllEntityRecords } = await import('../telegram/management');
    await expect(getAllEntityRecords()).rejects.toThrow('not a valid MiniStore entity');
  });

  it('uses the authenticated channel account when Bot API entity deletion fails', async () => {
    const deleteMessage = vi
      .fn()
      .mockRejectedValue(new Error('https://api.telegram.org/bot123456:bot-secret/deleteMessage'));
    mtprotoMocks.deleteChannelMessage.mockResolvedValue(undefined);
    vi.doMock('grammy', () => ({
      Api: class {
        deleteMessage = deleteMessage;
      },
    }));

    try {
      const { deleteEntity } = await import('../telegram/management');
      await expect(deleteEntity(34)).resolves.toBe(true);

      expect(deleteMessage).toHaveBeenCalledWith('-1009876543210', 34);
      expect(mtprotoMocks.deleteChannelMessage).toHaveBeenCalledWith('-1009876543210', 34);
    } finally {
      vi.doUnmock('grammy');
    }
  });
});
