import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMockFolder,
  createMockResource,
  createMockUser,
  resetEnv,
  setupEnv,
} from './helpers';

describe('Store screen navigation', () => {
  const root = createMockFolder({ id: 'folder:root-folder', name: 'Root folder' });
  const parent = createMockFolder({
    id: 'folder:parent',
    name: 'Parent',
    parentId: root.id,
  });
  const current = createMockFolder({
    id: 'folder:current',
    name: 'Current',
    parentId: parent.id,
  });
  const resource = createMockResource({
    id: 'resource:file',
    title: 'Document',
    folderId: current.id,
  });
  const index = {
    getFolder: vi.fn(),
    getChildFolders: vi.fn(),
    getRootFolders: vi.fn(),
    getResources: vi.fn(),
    getResource: vi.fn(),
    isInitialized: vi.fn(() => true),
  };
  const users = {
    canAccessStore: vi.fn(() => true),
    getUserById: vi.fn(() => ({ favorites: [resource.id] })),
    getAllUsers: vi.fn(() => []),
    getPendingRequests: vi.fn(() => []),
    isAdmin: vi.fn(() => false),
    approveUser: vi.fn(async () => createMockUser({ telegramId: 12345, firstName: 'Requester' })),
    rejectUser: vi.fn(async () => createMockUser({ telegramId: 12345, firstName: 'Requester' })),
  };
  const permissions = { hasPermission: vi.fn(() => false) };
  const assistant = {
    isAssistantConfigured: () => false,
    cancelAssistantConversation: vi.fn(),
  };
  const visibility = {
    canAccessFolder: vi.fn(() => true),
    canAccessResource: vi.fn(() => true),
  };
  const deletedResources = vi.fn(() => [] as ReturnType<typeof createMockResource>[]);
  const createFolder = vi.fn(async () => createMockFolder({ id: 'folder:created' }));
  const notifyUserOfAccessDecision = vi.fn(async () => true);

  beforeEach(() => {
    setupEnv();
    vi.resetModules();
    permissions.hasPermission.mockReset().mockReturnValue(false);
    assistant.cancelAssistantConversation.mockReset();
    users.getAllUsers.mockReset().mockReturnValue([]);
    users.getPendingRequests.mockReset().mockReturnValue([]);
    users.approveUser
      .mockReset()
      .mockResolvedValue(createMockUser({ telegramId: 12345, firstName: 'Requester' }));
    users.rejectUser
      .mockReset()
      .mockResolvedValue(createMockUser({ telegramId: 12345, firstName: 'Requester' }));
    users.isAdmin.mockReset().mockReturnValue(false);
    notifyUserOfAccessDecision.mockReset().mockResolvedValue(true);
    createFolder.mockReset().mockResolvedValue(createMockFolder({ id: 'folder:created' }));
    deletedResources.mockReset().mockReturnValue([]);
    index.getFolder.mockImplementation((id: string) =>
      [root, parent, current].find((folder) => folder.id === id),
    );
    index.getChildFolders.mockReturnValue([]);
    index.getRootFolders.mockReturnValue([]);
    index.getResources.mockReturnValue([resource]);
    index.getResource.mockImplementation((id: string) =>
      id === resource.id ? resource : undefined,
    );
    users.getUserById.mockReturnValue({ favorites: [resource.id] });
    vi.doMock('../telegram/index', () => ({ index }));
    vi.doMock('../services/users', () => users);
    vi.doMock('../services/notifications', () => ({ notifyUserOfAccessDecision }));
    vi.doMock('../services/resources', () => ({
      getAllResources: () => [],
      getDeletedResources: deletedResources,
      getDeletedResourceVersions: vi.fn(() => []),
      getResource: (id: string) => (id === resource.id ? resource : undefined),
      getResourceVersions: () => [],
      searchResources: () => [resource],
      updateResource: vi.fn(),
    }));
    vi.doMock('../services/permissions', () => permissions);
    vi.doMock('../services/visibility', () => visibility);
    vi.doMock('../services/assistant', () => assistant);
    vi.doMock('../services/folders', () => ({
      createFolder,
      getFolderBreadcrumb: () => [root, parent, current],
      getDeletedFolders: () => [],
      renameFolder: vi.fn(),
    }));
    vi.doMock('../telegram/storage', () => ({ formatFileSize: () => '1 KB' }));
  });

  afterAll(() => resetEnv());

  it('provides ancestor navigation and returns file details to the same folder page', async () => {
    permissions.hasPermission.mockReturnValue(true);
    const { showBrowse } = await import('../handlers/screens');
    const ctx = {
      from: { id: 12345 },
      reply: vi.fn(),
    };

    await showBrowse(ctx as never, current.id, 0, 'recent');

    const keyboard = ctx.reply.mock.calls[0][1].reply_markup;
    const buttons = keyboard.inline_keyboard.flat();
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'lib:browse:root',
    );
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'lib:browse:root-folder',
    );
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'lib:browse:parent',
    );
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'lib:resource:file|lib:b:current:0:r',
    );
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'lib:upload:current|lib:b:current:0:r',
    );
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'lib:folder-create:current|lib:b:current:0:r',
    );
  });

  it('uses the supplied source screen for a text prompt Back button', async () => {
    const { promptForText } = await import('../handlers/screens');
    const ctx = {
      from: { id: 12345 },
      reply: vi.fn(),
      api: { deleteMessage: vi.fn() },
    };

    await promptForText(
      ctx as never,
      { type: 'folder-rename', folderId: current.id },
      'Send a new folder name.',
      'lib:folder:current|admin:folders:2',
    );

    const buttons = ctx.reply.mock.calls[0][1].reply_markup.inline_keyboard.flat();
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'lib:folder:current|admin:folders:2',
    );
  });

  it('keeps the users and pending-requests page in their item callbacks', async () => {
    permissions.hasPermission.mockReturnValue(true);
    const accounts = Array.from({ length: 19 }, (_, index) =>
      createMockUser({ telegramId: 100 + index, firstName: `User ${index}` }),
    );
    users.getAllUsers.mockReturnValue(accounts);
    users.getPendingRequests.mockReturnValue(accounts);
    const { showAdminUsers, showPendingRequests, showAdminUser } =
      await import('../handlers/screens');
    const ctx = { from: { id: 1 }, reply: vi.fn() };

    await showAdminUsers(ctx as never, 2);
    let buttons = ctx.reply.mock.calls[0][1].reply_markup.inline_keyboard.flat();
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'lib:user:116|admin:users:2',
    );

    await showAdminUser(ctx as never, 116, 'admin:users:2');
    buttons = ctx.reply.mock.calls[1][1].reply_markup.inline_keyboard.flat();
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'admin:users:2',
    );

    await showPendingRequests(ctx as never, 2);
    buttons = ctx.reply.mock.calls[2][1].reply_markup.inline_keyboard.flat();
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'approve:110|admin:requests:2',
    );
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'reject:110|admin:requests:2',
    );
  });

  it.each([
    ['approve:12345|admin:requests:3', 'admin:requests:3'],
    ['reject:12345|admin:users:2', 'admin:users:2'],
  ])('returns from an access decision to %s', async (callbackData, returnTarget) => {
    users.isAdmin.mockReturnValue(true);
    permissions.hasPermission.mockReturnValue(true);
    const { registerAdminCallbacks } = await import('../handlers/callbacks/admin');
    const handlers: Array<(ctx: never) => Promise<unknown>> = [];
    registerAdminCallbacks({
      on: (_filter: string, handler: (ctx: never) => Promise<unknown>) => handlers.push(handler),
    } as never);
    const ctx = {
      callbackQuery: { data: callbackData },
      from: { id: 1 },
      answerCallbackQuery: vi.fn(async () => undefined),
      editMessageText: vi.fn(async () => undefined),
      reply: vi.fn(async () => undefined),
    };

    await handlers[0](ctx as never);

    expect(ctx.editMessageText).toHaveBeenCalledWith(
      expect.stringContaining('Requester'),
      expect.objectContaining({
        reply_markup: {
          inline_keyboard: [[expect.objectContaining({ callback_data: returnTarget })]],
        },
      }),
    );
  });

  it('does not expose internal errors from access decisions', async () => {
    users.isAdmin.mockReturnValue(true);
    permissions.hasPermission.mockReturnValue(true);
    users.approveUser.mockRejectedValueOnce(new Error('database password: private-value'));
    const { registerAdminCallbacks } = await import('../handlers/callbacks/admin');
    const handlers: Array<(ctx: never) => Promise<unknown>> = [];
    registerAdminCallbacks({
      on: (_filter: string, handler: (ctx: never) => Promise<unknown>) => handlers.push(handler),
    } as never);
    const ctx = {
      callbackQuery: { data: 'approve:12345' },
      from: { id: 1 },
      answerCallbackQuery: vi.fn(async () => undefined),
      editMessageText: vi.fn(async () => undefined),
      reply: vi.fn(async () => undefined),
    };

    await handlers[0](ctx as never);

    expect(ctx.reply).toHaveBeenCalledWith('Could not process this request. Please try again.');
    expect(JSON.stringify(ctx.reply.mock.calls)).not.toContain('private-value');
  });

  it('returns to the originating admin folder detail after creating a subfolder', async () => {
    permissions.hasPermission.mockReturnValue(true);
    const { promptForText } = await import('../handlers/screens');
    const { registerTextActionHandlers } = await import('../handlers/text-actions');
    const handlers = new Map<string, (ctx: never) => Promise<unknown>>();
    registerTextActionHandlers({
      on: (filter: string, handler: (ctx: never) => Promise<unknown>) =>
        handlers.set(filter, handler),
    } as never);
    const ctx = {
      from: { id: 12345 },
      message: { text: 'Child folder', entities: [], message_id: 50 },
      reply: vi.fn(),
      api: { deleteMessage: vi.fn() },
    };

    await promptForText(
      ctx as never,
      { type: 'folder-create', parentId: parent.id },
      'Send the new folder name.',
      `lib:folder:${parent.id.slice('folder:'.length)}|admin:folders:2`,
    );
    await handlers.get('message:text')!(ctx as never);

    const lastReply = ctx.reply.mock.calls.at(-1);
    expect(lastReply?.[0]).toContain('Parent');
    expect(
      lastReply?.[1].reply_markup.inline_keyboard
        .flat()
        .map((button: { callback_data?: string }) => button.callback_data),
    ).toContain('admin:folders:2');
  });

  it('does not expose internal errors from text actions', async () => {
    permissions.hasPermission.mockReturnValue(true);
    createFolder.mockRejectedValueOnce(new Error('database password: private-value'));
    const { promptForText } = await import('../handlers/screens');
    const { registerTextActionHandlers } = await import('../handlers/text-actions');
    const handlers = new Map<string, (ctx: never) => Promise<unknown>>();
    registerTextActionHandlers({
      on: (filter: string, handler: (ctx: never) => Promise<unknown>) =>
        handlers.set(filter, handler),
    } as never);
    const ctx = {
      from: { id: 12345 },
      message: { text: 'Child folder', entities: [], message_id: 50 },
      reply: vi.fn(async () => undefined),
      api: { deleteMessage: vi.fn() },
    };

    await promptForText(
      ctx as never,
      { type: 'folder-create', parentId: parent.id },
      'Send the new folder name.',
    );
    await handlers.get('message:text')!(ctx as never);

    expect(ctx.reply).toHaveBeenLastCalledWith('Could not complete that action. Please try again.');
    expect(JSON.stringify(ctx.reply.mock.calls)).not.toContain('private-value');
  });

  it('keeps the recycle-bin page in item details and restore controls', async () => {
    permissions.hasPermission.mockReturnValue(true);
    deletedResources.mockReturnValue(
      Array.from({ length: 10 }, (_, index) =>
        createMockResource({
          id: `resource:deleted-${index}`,
          title: `Deleted ${index}`,
          isDeleted: true,
        }),
      ),
    );
    const { showRecycleBin } = await import('../handlers/screens');
    const ctx = { from: { id: 12345 }, reply: vi.fn() };

    await showRecycleBin(ctx as never, 1);

    const buttons = ctx.reply.mock.calls[0][1].reply_markup.inline_keyboard.flat();
    const callbacks = buttons.map((button: { callback_data?: string }) => button.callback_data);
    expect(callbacks).toContain('lib:trash-resource:deleted-8:1');
    expect(callbacks).toContain('lib:restore-resource:deleted-8:1');
  });

  it('preserves search and favorites as the return destination from resource details', async () => {
    const { showFavorites, showSearchResults } = await import('../handlers/screens');
    const ctx = {
      from: { id: 12345 },
      reply: vi.fn(),
    };

    await showSearchResults(ctx as never, 'document');
    const searchButton = ctx.reply.mock.calls[0][1].reply_markup.inline_keyboard
      .flat()
      .find((button: { callback_data?: string }) =>
        button.callback_data?.startsWith('lib:resource:'),
      );
    expect(searchButton.callback_data).toMatch(/^lib:resource:file\|lib:search-results:/);

    await showFavorites(ctx as never);
    const favoriteButton = ctx.reply.mock.calls[1][1].reply_markup.inline_keyboard
      .flat()
      .find((button: { callback_data?: string }) =>
        button.callback_data?.startsWith('lib:resource:'),
      );
    expect(favoriteButton.callback_data).toBe('lib:resource:file|lib:favorites');
  });

  it('lists deleted historical versions with individual restore actions', async () => {
    permissions.hasPermission.mockImplementation(
      (_telegramId: number, permission: string) => permission === 'delete_resources',
    );
    const deletedVersion = {
      type: 'resource_version',
      id: 'resource_version:file-1',
      resourceId: resource.id,
      version: 1,
      fileName: 'Old document.pdf',
      fileType: resource.fileType,
      fileSize: resource.fileSize,
      storageMessageId: 99,
      storageFileId: 'old-file-id',
      uploaderId: 12345,
      isDeleted: true,
      deletedAt: '2026-01-01T00:00:00.000Z',
      createdAt: resource.createdAt,
      updatedAt: resource.updatedAt,
    };
    const { getDeletedResourceVersions } = await import('../services/resources');
    vi.mocked(getDeletedResourceVersions).mockReturnValue([deletedVersion] as never);
    const { showRecycleBin } = await import('../handlers/screens/admin');
    const ctx = {
      from: { id: 12345 },
      reply: vi.fn(),
    };

    await showRecycleBin(ctx as never);

    const buttons = ctx.reply.mock.calls[0][1].reply_markup.inline_keyboard.flat();
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'lib:trash-version:file:1:0',
    );
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'lib:restore-version:file:1:0',
    );
  });

  it('clears a pending text action when opening the store or starting an upload', async () => {
    const {
      assistantFlowActive,
      assistantPromptMessages,
      assistantThinkingMessages,
      getAssistantPromptMessageKey,
      textActionState,
    } = await import('../handlers/state');
    const { promptForText, showHome } = await import('../handlers/screens');
    const {
      promptForUpload,
      uploadFolderState,
      uploadSetupState,
      uploadVersionState,
      uploadVisibilityState,
    } = await import('../handlers/uploads');
    const ctx = {
      from: { id: 12345 },
      reply: vi.fn(),
      api: { deleteMessage: vi.fn() },
    };

    assistantFlowActive.add(12345);
    textActionState.set(12345, { type: 'assistant-question' });
    assistantPromptMessages.set(getAssistantPromptMessageKey(12345, 1), {
      userId: 12345,
      chatId: 12345,
      promptMessageId: 1,
      replyMessageId: 2,
      conversationPrefixLength: 0,
    });
    assistantThinkingMessages.set(12345, { chatId: 12345, messageId: 3 });
    await showHome(ctx as never);
    expect(assistantFlowActive.has(12345)).toBe(false);
    expect(textActionState.has(12345)).toBe(false);
    expect(assistantPromptMessages.size).toBe(0);
    expect(assistantThinkingMessages.has(12345)).toBe(false);
    expect(assistant.cancelAssistantConversation).toHaveBeenCalledWith(12345);
    expect(ctx.api.deleteMessage).toHaveBeenCalledWith(12345, 3);

    assistantFlowActive.add(12345);
    textActionState.set(12345, { type: 'assistant-question' });
    assistantPromptMessages.set(getAssistantPromptMessageKey(12345, 4), {
      userId: 12345,
      chatId: 12345,
      promptMessageId: 4,
      replyMessageId: 5,
      conversationPrefixLength: 0,
    });
    await promptForUpload(ctx as never, 12345, { type: 'new', folderId: null });
    expect(assistantFlowActive.has(12345)).toBe(false);
    expect(textActionState.has(12345)).toBe(false);
    expect(assistantPromptMessages.size).toBe(0);

    assistantFlowActive.add(12345);
    textActionState.set(12345, { type: 'assistant-question' });
    assistantPromptMessages.set(getAssistantPromptMessageKey(12345, 6), {
      userId: 12345,
      chatId: 12345,
      promptMessageId: 6,
      replyMessageId: 7,
      conversationPrefixLength: 0,
    });
    await promptForText(ctx as never, { type: 'search' }, 'Send a search phrase.');
    expect(assistantFlowActive.has(12345)).toBe(false);
    expect(textActionState.get(12345)).toEqual({ type: 'search' });
    expect(assistantPromptMessages.size).toBe(0);
    expect(uploadSetupState.has(12345)).toBe(false);

    uploadFolderState.set(12345, null);
    uploadVersionState.set(12345, resource.id);
    uploadVisibilityState.set(12345, { mode: 'private' });
    uploadSetupState.set(12345, { folderId: null, userIds: new Set() });
    await promptForText(ctx as never, { type: 'assistant-question' }, 'Ask a question.');
    expect(uploadFolderState.has(12345)).toBe(false);
    expect(uploadVersionState.has(12345)).toBe(false);
    expect(uploadVisibilityState.has(12345)).toBe(false);
    expect(uploadSetupState.has(12345)).toBe(false);
  });

  it('clears assistant and upload state when navigating to another screen', async () => {
    const {
      assistantFlowActive,
      assistantPromptMessages,
      assistantThinkingMessages,
      getAssistantPromptMessageKey,
      textActionState,
    } = await import('../handlers/state');
    const { showFavorites } = await import('../handlers/screens');
    const { uploadFolderState, uploadSetupState } = await import('../handlers/uploads');
    const ctx = {
      from: { id: 12345 },
      reply: vi.fn(),
      api: { deleteMessage: vi.fn() },
    };

    assistantFlowActive.add(12345);
    textActionState.set(12345, { type: 'assistant-question' });
    assistantPromptMessages.set(getAssistantPromptMessageKey(12345, 10), {
      userId: 12345,
      chatId: 12345,
      promptMessageId: 10,
      replyMessageId: 11,
      conversationPrefixLength: 0,
    });
    assistantThinkingMessages.set(12345, { chatId: 12345, messageId: 12 });
    uploadFolderState.set(12345, null);
    uploadSetupState.set(12345, { folderId: null, userIds: new Set() });

    await showFavorites(ctx as never);

    expect(assistantFlowActive.has(12345)).toBe(false);
    expect(textActionState.has(12345)).toBe(false);
    expect(assistantPromptMessages.size).toBe(0);
    expect(assistantThinkingMessages.has(12345)).toBe(false);
    expect(uploadFolderState.has(12345)).toBe(false);
    expect(uploadSetupState.has(12345)).toBe(false);
    expect(ctx.api.deleteMessage).toHaveBeenCalledWith(12345, 12);
  });

  it('discards visibility drafts when navigating away from customization', async () => {
    const { customVisibilitySelections } = await import('../handlers/state');
    const { showFavorites } = await import('../handlers/screens');
    const ctx = {
      from: { id: 12345 },
      reply: vi.fn(),
    };
    const draftKey = '12345:resource:draft-target';
    customVisibilitySelections.set(draftKey, new Set([54321]));

    await showFavorites(ctx as never);

    expect(customVisibilitySelections.has(draftKey)).toBe(false);
  });

  it('uses a paginated, non-Markdown user list for the admin users screen', async () => {
    const accountList = Array.from({ length: 17 }, (_, index) =>
      createMockUser({
        telegramId: index + 100,
        firstName: index === 0 ? '*[Alice](tg://user?id=999)*' : `Account ${index}`,
      }),
    );
    users.getAllUsers.mockReturnValue(accountList);
    permissions.hasPermission.mockReturnValue(true);
    const { showAdminUsers } = await import('../handlers/screens/admin');
    const ctx = {
      from: { id: 12345 },
      reply: vi.fn(),
    };

    await showAdminUsers(ctx as never);

    const [text, options] = ctx.reply.mock.calls[0];
    const buttons = options.reply_markup.inline_keyboard.flat();
    expect(text).toContain('Users (17) · page 1/3');
    expect(
      buttons.some((button: { text: string }) => button.text === '👤 *[Alice](tg://user?id=999)*'),
    ).toBe(true);
    expect(
      buttons.some(
        (button: { callback_data?: string }) => button.callback_data === 'admin:users:1',
      ),
    ).toBe(true);
    expect(options.parse_mode).toBeUndefined();

    await showAdminUsers(ctx as never, 2);
    expect(ctx.reply.mock.calls[1][0]).toContain('Users (17) · page 3/3');
  });
});
