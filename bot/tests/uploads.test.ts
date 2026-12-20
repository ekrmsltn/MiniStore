import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockResource, createMockUser, setupEnv } from './helpers';

type StoredFile = {
  fileName: string;
  mimeType: string;
  fileSize: number;
  messageId: number;
  fileId: string;
};

type CallbackHandler = {
  filter: RegExp;
  handler: (ctx: never) => Promise<void>;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function getCallbackData(
  ctx: { reply: ReturnType<typeof vi.fn>; editMessageText: ReturnType<typeof vi.fn> },
  prefix: string,
) {
  const options = ctx.reply.mock.calls.at(-1)?.[1] ?? ctx.editMessageText.mock.calls.at(-1)?.[1];
  const keyboard = options?.reply_markup;
  return keyboard.inline_keyboard
    .flat()
    .map((button: { callback_data?: string }) => button.callback_data)
    .find((data: string | undefined) => data?.startsWith(prefix));
}

describe('upload cancellation', () => {
  beforeEach(() => {
    setupEnv();
    vi.resetModules();
  });

  async function createUploadHarness(
    options: {
      createResource?: () => Promise<ReturnType<typeof createMockResource>>;
      createResourceVersion?: () => Promise<ReturnType<typeof createMockResource>>;
      uploadTelegramMedia?: () => Promise<StoredFile>;
    } = {},
  ) {
    const storedFile: StoredFile = {
      fileName: 'report.pdf',
      mimeType: 'application/pdf',
      fileSize: 1024,
      messageId: 77,
      fileId: 'stored-file',
    };
    let currentUser = createMockUser({ telegramId: 12345 });
    let uploadPermission = true;
    const createResource = vi.fn(
      options.createResource ?? (async () => createMockResource({ folderId: null })),
    );
    const createResourceVersion = vi.fn(
      options.createResourceVersion ?? (async () => createMockResource({ version: 2 })),
    );
    const uploadTelegramMedia = vi.fn(options.uploadTelegramMedia ?? (async () => storedFile));
    const deleteFile = vi.fn(async () => undefined);
    vi.doMock('../config', () => ({ loadConfig: () => ({ ownerId: 1 }) }));
    vi.doMock('../services/users', () => ({
      getUserById: () => currentUser,
      getAllUsers: () => [],
    }));
    vi.doMock('../services/resources', () => ({
      createResource,
      createResourceVersion,
      checkDuplicateResource: () => undefined,
    }));
    vi.doMock('../telegram/storage', () => ({
      uploadTelegramMedia,
      deleteFile,
      formatFileSize: () => '1 KB',
    }));
    vi.doMock('../telegram/index', () => ({
      index: {
        getResource: (id: string) =>
          id === 'resource:def456' ? createMockResource({ folderId: null }) : undefined,
        getFolder: () => undefined,
        getResources: () => [],
        getResourceVersions: () => [],
      },
    }));
    vi.doMock('../services/permissions', () => ({ hasPermission: () => uploadPermission }));
    vi.doMock('../services/visibility', () => ({
      canAccessFolder: () => true,
      canAccessResource: () => true,
    }));
    vi.doMock('../handlers/assistant-ui', () => ({ deactivateAssistantFlow: vi.fn() }));

    const { promptForUpload, registerUploadHandlers } = await import('../handlers/uploads');
    const callbackHandlers: CallbackHandler[] = [];
    let fileHandler: ((ctx: never) => Promise<void>) | undefined;
    registerUploadHandlers({
      callbackQuery: (filter: RegExp, handler: (ctx: never) => Promise<void>) =>
        callbackHandlers.push({ filter, handler }),
      on: (_filter: unknown, handler: (ctx: never) => Promise<void>) => {
        fileHandler = handler;
      },
    } as never);

    async function invokeCallback(data: string) {
      const callback = callbackHandlers.find(({ filter }) => filter.test(data));
      if (!callback) throw new Error(`No callback handler registered for ${data}`);
      const ctx = {
        from: { id: 12345 },
        match: data.match(callback.filter),
        answerCallbackQuery: vi.fn(async () => undefined),
        editMessageText: vi.fn(async () => undefined),
        reply: vi.fn(async () => undefined),
      };
      await callback.handler(ctx as never);
      return ctx;
    }

    async function startNewUploadSession() {
      const promptContext = {
        reply: vi.fn(async () => undefined),
        editMessageText: vi.fn(async () => undefined),
      };
      await promptForUpload(promptContext as never, 12345, { type: 'new', folderId: null });
      const visibilityData = getCallbackData(promptContext, 'upload:visibility:private');
      if (!visibilityData) throw new Error('Private visibility button was not rendered');
      const activeContext = await invokeCallback(visibilityData);
      const cancelData = getCallbackData(activeContext, 'upload:cancel');
      const finishData = getCallbackData(activeContext, 'upload:finish');
      if (!cancelData || !finishData) throw new Error('Upload session controls were not rendered');
      return { cancelData, finishData };
    }

    async function startVersionUploadSession() {
      const promptContext = {
        reply: vi.fn(async () => undefined),
        editMessageText: vi.fn(async () => undefined),
      };
      await promptForUpload(promptContext as never, 12345, {
        type: 'version',
        resourceId: 'resource:def456',
      });
      const cancelData = getCallbackData(promptContext, 'upload:cancel');
      if (!cancelData) throw new Error('Version upload cancel button was not rendered');
      return { cancelData };
    }

    function createFileContext() {
      return {
        from: { id: 12345 },
        msg: {
          message_id: 50,
          document: {
            file_id: 'incoming-file',
            file_name: 'report.pdf',
            file_size: 1024,
            mime_type: 'application/pdf',
          },
        },
        reply: vi.fn(async () => undefined),
      };
    }

    return {
      promptForUpload,
      createResource,
      createResourceVersion,
      uploadTelegramMedia,
      deleteFile,
      invokeCallback,
      startNewUploadSession,
      startVersionUploadSession,
      createFileContext,
      updateAuthorization(user: ReturnType<typeof createMockUser>, hasUploadPermission: boolean) {
        currentUser = user;
        uploadPermission = hasUploadPermission;
      },
      get fileHandler() {
        if (!fileHandler) throw new Error('File handler was not registered');
        return fileHandler;
      },
    };
  }

  it('does not let old session buttons finish or cancel a newer upload', async () => {
    const harness = await createUploadHarness();
    const oldSession = await harness.startNewUploadSession();
    const newSession = await harness.startNewUploadSession();

    const oldCancel = await harness.invokeCallback(oldSession.cancelData);
    const oldFinish = await harness.invokeCallback(oldSession.finishData);
    const { uploadFolderState, uploadVisibilityState } = await import('../handlers/uploads');

    expect(oldCancel.answerCallbackQuery).toHaveBeenCalledWith({
      text: 'This upload session has expired.',
    });
    expect(oldFinish.answerCallbackQuery).toHaveBeenCalledWith({
      text: 'This upload session has expired.',
    });
    expect(oldCancel.editMessageText).not.toHaveBeenCalled();
    expect(oldFinish.editMessageText).not.toHaveBeenCalled();
    expect(uploadFolderState.has(12345)).toBe(true);
    expect(uploadVisibilityState.has(12345)).toBe(true);

    await harness.invokeCallback(newSession.finishData);
    expect(uploadFolderState.has(12345)).toBe(false);
  });

  it('lets custom visibility go back to choices and returns upload setup to its source', async () => {
    const harness = await createUploadHarness();
    const promptContext = {
      reply: vi.fn(async () => undefined),
      editMessageText: vi.fn(async () => undefined),
    };
    await harness.promptForUpload(
      promptContext as never,
      12345,
      { type: 'new', folderId: null },
      'admin:resources:3',
    );

    const customData = getCallbackData(promptContext, 'upload:visibility:custom:');
    if (!customData) throw new Error('Customize button was not rendered');
    const customContext = await harness.invokeCallback(customData);
    const backData = getCallbackData(customContext, 'upload:visibility:back:');
    if (!backData) throw new Error('Visibility Back button was not rendered');
    const choicesContext = await harness.invokeCallback(backData);

    expect(choicesContext.editMessageText).toHaveBeenCalledWith(
      expect.stringContaining('Choose who can access'),
      expect.objectContaining({ reply_markup: expect.anything() }),
    );
    const cancelData = getCallbackData(choicesContext, 'upload:cancel:');
    if (!cancelData) throw new Error('Upload Back button was not rendered');
    const cancelledContext = await harness.invokeCallback(cancelData);
    const returnTarget = getCallbackData(cancelledContext, 'admin:resources:3');

    expect(returnTarget).toBe('admin:resources:3');
    expect(cancelledContext.editMessageText).toHaveBeenCalledWith(
      'Upload session cancelled.',
      expect.objectContaining({ reply_markup: expect.anything() }),
    );
  });

  it('keeps a Back route on a completed version upload', async () => {
    const harness = await createUploadHarness();
    await harness.startVersionUploadSession();
    const fileContext = harness.createFileContext();

    await harness.fileHandler(fileContext as never);

    const options = fileContext.reply.mock.calls.at(-1)?.[1];
    const callbacks = options?.reply_markup.inline_keyboard
      .flat()
      .map((button: { callback_data?: string }) => button.callback_data);
    expect(callbacks).toContain('lib:resource:def456');
  });

  it.each([
    {
      change: 'permission revoked',
      user: createMockUser({ telegramId: 12345, role: 'admin', permissions: [] }),
      stillHasPermission: false,
    },
    {
      change: 'uploader suspended',
      user: createMockUser({ telegramId: 12345, role: 'suspended', status: 'suspended' }),
      stillHasPermission: true,
    },
  ])(
    'does not persist a file if the $change while Telegram storage is pending',
    async ({ user, stillHasPermission }) => {
      const storage = deferred<StoredFile>();
      const harness = await createUploadHarness({ uploadTelegramMedia: () => storage.promise });
      await harness.startNewUploadSession();
      const fileContext = harness.createFileContext();

      const uploadPromise = harness.fileHandler(fileContext as never);
      await vi.waitFor(() => expect(harness.uploadTelegramMedia).toHaveBeenCalledOnce());
      harness.updateAuthorization(user, stillHasPermission);
      storage.resolve({
        fileName: 'report.pdf',
        mimeType: 'application/pdf',
        fileSize: 1024,
        messageId: 77,
        fileId: 'stored-file',
      });

      await uploadPromise;

      expect(harness.createResource).not.toHaveBeenCalled();
      expect(harness.createResourceVersion).not.toHaveBeenCalled();
      expect(harness.deleteFile).toHaveBeenCalledWith(77);
      expect(fileContext.reply).toHaveBeenCalledWith(expect.stringContaining('upload permission'));
    },
  );

  it('discards a file whose upload session is cancelled while Telegram storage is pending', async () => {
    const storageUpload = deferred<StoredFile>();
    const harness = await createUploadHarness({ uploadTelegramMedia: () => storageUpload.promise });
    const session = await harness.startNewUploadSession();
    const fileContext = harness.createFileContext();
    const uploadPromise = harness.fileHandler(fileContext as never);
    await vi.waitFor(() => expect(harness.uploadTelegramMedia).toHaveBeenCalledOnce());

    await harness.invokeCallback(session.cancelData);
    storageUpload.resolve({
      fileName: 'report.pdf',
      mimeType: 'application/pdf',
      fileSize: 1024,
      messageId: 77,
      fileId: 'stored-file',
    });
    await uploadPromise;

    expect(harness.createResource).not.toHaveBeenCalled();
    expect(harness.deleteFile).toHaveBeenCalledWith(77);
    expect(fileContext.reply).toHaveBeenCalledWith(
      'Upload was cancelled before it could be saved.',
    );
  });

  it('does not expose internal persistence errors in upload replies', async () => {
    const harness = await createUploadHarness({
      createResource: async () => {
        throw new Error('database password: private-value');
      },
    });
    await harness.startNewUploadSession();
    const fileContext = harness.createFileContext();

    await harness.fileHandler(fileContext as never);

    expect(fileContext.reply).toHaveBeenLastCalledWith(
      '❌ The upload could not be completed. Please try again.',
    );
    expect(JSON.stringify(fileContext.reply.mock.calls)).not.toContain('private-value');
  });

  it.each([
    ['new file', 'resource' as const],
    ['new version', 'version' as const],
  ])('reports that an in-progress %s save will finish when cancelled', async (_label, kind) => {
    const save = deferred<ReturnType<typeof createMockResource>>();
    const harness = await createUploadHarness(
      kind === 'resource'
        ? { createResource: () => save.promise }
        : { createResourceVersion: () => save.promise },
    );
    const session =
      kind === 'resource'
        ? await harness.startNewUploadSession()
        : await harness.startVersionUploadSession();
    const fileContext = harness.createFileContext();
    const uploadPromise = harness.fileHandler(fileContext as never);
    const saveFunction =
      kind === 'resource' ? harness.createResource : harness.createResourceVersion;
    await vi.waitFor(() => expect(saveFunction).toHaveBeenCalledOnce());

    const cancelContext = await harness.invokeCallback(session.cancelData);
    expect(cancelContext.editMessageText).toHaveBeenCalledWith(
      'Upload session cancelled. A file already being saved will still finish.',
      expect.any(Object),
    );

    save.resolve(createMockResource({ folderId: null, version: 2 }));
    await uploadPromise;

    expect(harness.deleteFile).not.toHaveBeenCalled();
    if (kind === 'resource') {
      expect(fileContext.reply).toHaveBeenCalledWith(
        expect.stringContaining('✅ File uploaded'),
        undefined,
      );
    } else {
      expect(fileContext.reply).toHaveBeenCalledWith(
        expect.stringContaining('✅ Version 2 uploaded'),
        expect.objectContaining({
          reply_markup: expect.objectContaining({
            inline_keyboard: [[expect.objectContaining({ callback_data: 'lib:resource:def456' })]],
          }),
        }),
      );
    }
    expect(fileContext.reply).not.toHaveBeenCalledWith(
      expect.stringContaining('Send more files or tap Done to finish.'),
      expect.any(Object),
    );
  });
});
