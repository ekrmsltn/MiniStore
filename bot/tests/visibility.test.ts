import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMockFolder,
  createMockResource,
  createMockUser,
  resetEnv,
  setupEnv,
} from './helpers';

describe('Resource visibility policy', () => {
  const users = [
    createMockUser({ telegramId: 12345 }),
    createMockUser({ id: 'user:54321', telegramId: 54321, role: 'admin' }),
    createMockUser({ id: 'user:67890', telegramId: 67890, status: 'inactive' }),
  ];
  let folders: ReturnType<typeof createMockFolder>[];
  const index = {
    getFolder: vi.fn(),
    getResource: vi.fn(),
    getUsers: vi.fn(() => users),
    getUserByTelegramId: vi.fn((telegramId: number) =>
      users.find((user) => user.telegramId === telegramId),
    ),
  };

  beforeEach(() => {
    setupEnv();
    vi.resetModules();
    folders = [];
    index.getFolder.mockImplementation((id: string) => folders.find((folder) => folder.id === id));
    vi.doMock('../telegram/index', () => ({ index }));
  });

  afterAll(() => {
    resetEnv();
  });

  it('defaults legacy resources to public while excluding inactive accounts', async () => {
    const { canAccessResource } = await import('../services/visibility');
    const legacyResource = createMockResource({ folderId: null });

    expect(canAccessResource(12345, legacyResource)).toBe(true);
    expect(canAccessResource(54321, legacyResource)).toBe(true);
    expect(canAccessResource(67890, legacyResource)).toBe(false);
    expect(canAccessResource(1, legacyResource)).toBe(true);
  });

  it('limits private resources to the owner and active admins', async () => {
    const { canAccessResource } = await import('../services/visibility');
    const resource = createMockResource({ folderId: null, visibility: { mode: 'private' } });

    expect(canAccessResource(1, resource)).toBe(true);
    expect(canAccessResource(54321, resource)).toBe(true);
    expect(canAccessResource(12345, resource)).toBe(false);
  });

  it('intersects child visibility with every ancestor instead of widening it', async () => {
    folders = [
      createMockFolder({
        id: 'folder:parent',
        visibility: { mode: 'custom', userIds: [12345] },
      }),
      createMockFolder({
        id: 'folder:child',
        parentId: 'folder:parent',
        visibility: { mode: 'public' },
      }),
    ];
    const { canAccessFolder, canAccessResource } = await import('../services/visibility');
    const resource = createMockResource({
      folderId: 'folder:child',
      visibility: { mode: 'public' },
    });

    expect(canAccessFolder(12345, 'folder:child')).toBe(true);
    expect(canAccessFolder(54321, 'folder:child')).toBe(false);
    expect(canAccessResource(12345, resource)).toBe(true);
    expect(canAccessResource(54321, resource)).toBe(false);
    expect(canAccessFolder(1, 'folder:child')).toBe(true);
  });

  it('applies an edited parent visibility immediately to its descendants', async () => {
    const parent = createMockFolder({
      id: 'folder:parent',
      visibility: { mode: 'custom', userIds: [12345] },
    });
    folders = [
      parent,
      createMockFolder({
        id: 'folder:child',
        parentId: 'folder:parent',
      }),
    ];
    const { canAccessFolder, canAccessResource } = await import('../services/visibility');
    const resource = createMockResource({ folderId: 'folder:child' });

    expect(canAccessFolder(12345, 'folder:child')).toBe(true);
    expect(canAccessResource(12345, resource)).toBe(true);

    parent.visibility = { mode: 'custom', userIds: [54321] };

    expect(canAccessFolder(12345, 'folder:child')).toBe(false);
    expect(canAccessResource(12345, resource)).toBe(false);
    expect(canAccessFolder(54321, 'folder:child')).toBe(true);
  });

  it('discards unsaved custom audience selections when Cancel returns to the visibility menu', async () => {
    const resource = createMockResource({
      id: 'resource:visibility-target',
      folderId: null,
      visibility: { mode: 'custom', userIds: [] },
    });
    index.getResource.mockImplementation((id: string) =>
      id === resource.id ? resource : undefined,
    );
    const { registerVisibilityHandlers } = await import('../handlers/visibility');
    let callbackHandler: ((ctx: never) => Promise<unknown>) | undefined;
    registerVisibilityHandlers({
      callbackQuery: (_filter: unknown, handler: (ctx: never) => Promise<unknown>) => {
        callbackHandler = handler;
      },
    } as never);
    const ctx = {
      from: { id: 1 },
      callbackQuery: { data: 'visibility:custom:resource:visibility-target:0' },
      answerCallbackQuery: vi.fn(),
      editMessageText: vi.fn(),
      reply: vi.fn(),
    };

    await callbackHandler!(ctx as never);
    const toggleButton = ctx.editMessageText.mock.calls[0][1].reply_markup.inline_keyboard
      .flat()
      .find((button: { callback_data?: string }) =>
        button.callback_data?.startsWith('visibility:toggle:'),
      );
    expect(toggleButton).toBeDefined();

    ctx.callbackQuery.data = toggleButton.callback_data;
    await callbackHandler!(ctx as never);
    expect(
      ctx.editMessageText.mock.calls[1][1].reply_markup.inline_keyboard
        .flat()
        .some((button: { text: string }) => button.text.startsWith('✅')),
    ).toBe(true);

    ctx.callbackQuery.data = 'visibility:open:resource:visibility-target';
    await callbackHandler!(ctx as never);
    ctx.callbackQuery.data = 'visibility:custom:resource:visibility-target:0';
    await callbackHandler!(ctx as never);

    expect(
      ctx.editMessageText.mock.calls[3][1].reply_markup.inline_keyboard
        .flat()
        .some((button: { text: string }) => button.text.startsWith('⬜')),
    ).toBe(true);

    const reopenedToggleButton = ctx.editMessageText.mock.calls[3][1].reply_markup.inline_keyboard
      .flat()
      .find((button: { callback_data?: string }) =>
        button.callback_data?.startsWith('visibility:toggle:'),
      );
    ctx.callbackQuery.data = reopenedToggleButton.callback_data;
    await callbackHandler!(ctx as never);
    const { clearCustomVisibilitySelectionsForUser } = await import('../handlers/state');
    expect(clearCustomVisibilitySelectionsForUser(1)).toBe(true);

    ctx.callbackQuery.data = 'visibility:custom:resource:visibility-target:0';
    await callbackHandler!(ctx as never);
    expect(
      ctx.editMessageText.mock.calls[5][1].reply_markup.inline_keyboard
        .flat()
        .some((button: { text: string }) => button.text.startsWith('✅')),
    ).toBe(false);
  });
});
