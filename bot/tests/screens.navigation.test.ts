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
    isAdmin: vi.fn(() => false),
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

  beforeEach(() => {
    setupEnv();
    vi.resetModules();
    permissions.hasPermission.mockReset().mockReturnValue(false);
    assistant.cancelAssistantConversation.mockReset();
    users.getAllUsers.mockReset().mockReturnValue([]);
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
    vi.doMock('../services/resources', () => ({
      getAllResources: () => [],
      getDeletedResources: () => [],
      getDeletedResourceVersions: vi.fn(() => []),
      getResource: (id: string) => (id === resource.id ? resource : undefined),
      getResourceVersions: () => [],
      searchResources: () => [resource],
    }));
    vi.doMock('../services/permissions', () => permissions);
    vi.doMock('../services/visibility', () => visibility);
    vi.doMock('../services/assistant', () => assistant);
    vi.doMock('../services/folders', () => ({
      getFolderBreadcrumb: () => [root, parent, current],
      getDeletedFolders: () => [],
    }));
    vi.doMock('../telegram/storage', () => ({ formatFileSize: () => '1 KB' }));
  });

  afterAll(() => resetEnv());

  it('provides ancestor navigation and returns file details to the same folder page', async () => {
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
      'lib:trash-version:file:1',
    );
    expect(buttons.map((button: { callback_data?: string }) => button.callback_data)).toContain(
      'lib:restore-version:file:1',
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
