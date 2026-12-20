import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnv, setupEnv } from './helpers';

describe('Storage file downloads', () => {
  const getFile = vi.fn();
  const deleteMessage = vi.fn();
  const deleteChannelMessage = vi.fn();
  const sendDocument = vi.fn();
  const sendPhoto = vi.fn();
  const downloadMedia = vi.fn();
  const getChannelMessage = vi.fn();
  const getMtprotoClient = vi.fn();
  const fetchMock = vi.fn();
  const loggerInfo = vi.fn();
  const loggerError = vi.fn();
  const loggerWarn = vi.fn();

  beforeEach(() => {
    setupEnv();
    vi.resetModules();
    getFile.mockReset();
    deleteMessage.mockReset();
    deleteChannelMessage.mockReset();
    sendDocument.mockReset();
    sendPhoto.mockReset();
    downloadMedia.mockReset();
    getChannelMessage.mockReset();
    getMtprotoClient.mockReset();
    fetchMock.mockReset();
    loggerInfo.mockReset();
    loggerError.mockReset();
    loggerWarn.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.doMock('grammy', () => ({
      Api: class {
        getFile = getFile;
        deleteMessage = deleteMessage;
        sendDocument = sendDocument;
        sendPhoto = sendPhoto;
      },
      InputFile: class {},
    }));
    getMtprotoClient.mockResolvedValue({ downloadMedia });
    vi.doMock('../telegram/mtproto', () => ({
      checkChannelReadAccess: vi.fn(),
      deleteChannelMessage,
      getChannelMessage,
      getMtprotoClient,
      hasChannelMessage: vi.fn(),
    }));
    vi.doMock('../logger', () => ({
      default: { info: loggerInfo, error: loggerError, warn: loggerWarn },
    }));
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    resetEnv();
  });

  it('uses the Bot API when the file is available there', async () => {
    getFile.mockResolvedValue({ file_path: 'documents/file.pdf' });
    fetchMock.mockResolvedValue({
      ok: true,
      arrayBuffer: async () => Buffer.from('file contents'),
    });

    const { downloadFile } = await import('../telegram/storage');

    await expect(downloadFile('telegram-file-id', 42)).resolves.toEqual(
      Buffer.from('file contents'),
    );
    expect(getFile).toHaveBeenCalledWith('telegram-file-id');
    expect(getChannelMessage).not.toHaveBeenCalled();
  });

  it('stores photos with sendPhoto instead of treating photo IDs as documents', async () => {
    sendPhoto.mockResolvedValue({
      message_id: 88,
      photo: [{ file_id: 'stored-photo-id', file_size: 2048 }],
    });
    const { uploadTelegramMedia } = await import('../telegram/storage');

    await expect(
      uploadTelegramMedia('photo', 'incoming-photo-id', 'photo_12.jpg', 1024, 'image/jpeg'),
    ).resolves.toEqual({
      messageId: 88,
      fileId: 'stored-photo-id',
      fileName: 'photo_12.jpg',
      fileSize: 2048,
      mimeType: 'image/jpeg',
    });
    expect(sendPhoto).toHaveBeenCalledWith('-1001234567890', 'incoming-photo-id', {
      caption: 'photo_12.jpg',
      disable_notification: true,
    });
    expect(sendDocument).not.toHaveBeenCalled();
    expect(loggerInfo).toHaveBeenCalledWith(
      expect.not.objectContaining({ fileName: expect.anything() }),
    );
  });

  it('does not put uploaded filenames in success or failure log fields', async () => {
    sendDocument.mockResolvedValue({
      message_id: 90,
      document: { file_id: 'stored-document-id', file_name: 'private-report.pdf', file_size: 2048 },
    });
    sendPhoto.mockResolvedValue({
      message_id: 89,
      photo: [{ file_id: 'stored-photo-id', file_size: 2048 }],
    });
    const { uploadFile, uploadTelegramMedia } = await import('../telegram/storage');

    await uploadFile({} as never, 'private-report.pdf', 1024);
    await uploadTelegramMedia(
      'photo',
      'incoming-file-id',
      'private-report.pdf',
      1024,
      'image/jpeg',
    );
    sendDocument.mockRejectedValue(new Error('Telegram upload failed'));
    await expect(uploadFile({} as never, 'private-report.pdf', 1024)).rejects.toThrow(
      'Failed to upload file',
    );
    sendPhoto.mockRejectedValue(new Error('Telegram upload failed'));
    await expect(
      uploadTelegramMedia('photo', 'incoming-file-id', 'private-report.pdf', 1024, 'image/jpeg'),
    ).rejects.toThrow('Failed to upload file');

    expect(loggerInfo).toHaveBeenCalledTimes(2);
    expect(loggerError).toHaveBeenCalledTimes(2);
    for (const [fields] of [...loggerInfo.mock.calls, ...loggerError.mock.calls]) {
      expect(fields).not.toHaveProperty('fileName');
    }
    expect(JSON.stringify([loggerInfo.mock.calls, loggerError.mock.calls])).not.toContain(
      'private-report.pdf',
    );
  });

  it('downloads files unsupported by the Bot API through the authenticated channel reader', async () => {
    getFile.mockRejectedValue(new Error('file too large'));
    getChannelMessage.mockResolvedValue({ id: 42 });
    downloadMedia.mockResolvedValue(Buffer.from('file contents'));
    const { downloadFile } = await import('../telegram/storage');

    await expect(downloadFile('telegram-file-id', 42)).resolves.toEqual(
      Buffer.from('file contents'),
    );
    expect(getFile).toHaveBeenCalledWith('telegram-file-id');
    expect(getChannelMessage).toHaveBeenCalledWith('-1001234567890', 42);
    expect(downloadMedia).toHaveBeenCalledWith({ id: 42 });
  });

  it('reports a channel access error if neither download route is available', async () => {
    getFile.mockRejectedValue(new Error('file too large'));
    getChannelMessage.mockResolvedValue(undefined);
    const { downloadFile } = await import('../telegram/storage');

    await expect(downloadFile('telegram-file-id', 404)).rejects.toThrow(
      'verify the owner Telegram account can access the Storage Channel',
    );
    expect(downloadMedia).not.toHaveBeenCalled();
  });

  it('falls back to the authenticated channel account when Bot API deletion fails', async () => {
    deleteMessage.mockRejectedValue(new Error('message is older than the Bot API limit'));
    deleteChannelMessage.mockResolvedValue(undefined);
    const { deleteFile } = await import('../telegram/storage');

    await expect(deleteFile(42)).resolves.toBe(true);
    expect(deleteMessage).toHaveBeenCalledWith('-1001234567890', 42);
    expect(deleteChannelMessage).toHaveBeenCalledWith('-1001234567890', 42);
  });

  it('does not expose raw Telegram failures when both deletion routes fail', async () => {
    deleteMessage.mockRejectedValue(
      new Error('https://api.telegram.org/bot123456:bot-secret/deleteMessage'),
    );
    deleteChannelMessage.mockRejectedValue(new Error('owner-session-secret'));
    const { deleteFile } = await import('../telegram/storage');

    await expect(deleteFile(42)).rejects.toThrow(
      'Could not delete the stored file with either the Bot API or authenticated channel account',
    );
  });
});
