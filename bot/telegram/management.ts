/**
 * Read-only Management Channel history reader for one-time imports.
 */

import { loadConfig } from '../config';
import logger from '../logger';
import { Entity, isVisibility } from '../models';
import { iterateChannelHistory } from './mtproto';

const config = loadConfig();

function getManagementChannelId(): string {
  if (!config.managementChannelId) {
    throw new Error('MANAGEMENT_CHANNEL_ID is required only for the one-time database import');
  }
  return config.managementChannelId;
}

/**
 * Read records directly from Telegram history. The in-memory index is rebuilt
 * from PostgreSQL on each process start. This is used only by the explicit
 * one-time importer; the Management Channel is never written to.
 */
export interface EntityRecord {
  entity: Entity;
  messageId: number;
}

function parseEntity(text: string, messageId: number): Entity | null {
  if (!text.trimStart().startsWith('{')) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    logger.warn({ err: error, messageId, msg: 'Failed to parse entity JSON' });
    throw new Error(`Management message ${messageId} contains malformed entity JSON`);
  }

  if (!isEntityRecord(parsed)) {
    logger.error({ messageId, msg: 'Management message has an invalid entity shape' });
    throw new Error(`Management message ${messageId} is not a valid MiniStore entity`);
  }
  return parsed;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isEntityRecord(value: unknown): value is Entity {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== 'string' ||
    typeof record.createdAt !== 'string' ||
    typeof record.updatedAt !== 'string'
  ) {
    return false;
  }

  switch (record.type) {
    case 'user':
      return (
        record.id.startsWith('user:') &&
        typeof record.telegramId === 'number' &&
        ['owner', 'admin', 'user', 'pending', 'rejected', 'suspended', 'blocked'].includes(
          String(record.role),
        ) &&
        ['active', 'inactive', 'suspended', 'blocked'].includes(String(record.status)) &&
        isStringArray(record.permissions) &&
        isStringArray(record.favorites)
      );
    case 'folder':
      return (
        record.id.startsWith('folder:') &&
        typeof record.name === 'string' &&
        (record.parentId === null || typeof record.parentId === 'string') &&
        typeof record.creatorId === 'number' &&
        (record.visibility === undefined || isVisibility(record.visibility)) &&
        typeof record.isDeleted === 'boolean' &&
        (record.deletedAt === null || typeof record.deletedAt === 'string') &&
        (record.deletionBatchId === undefined || typeof record.deletionBatchId === 'string')
      );
    case 'resource':
      return (
        record.id.startsWith('resource:') &&
        typeof record.title === 'string' &&
        typeof record.description === 'string' &&
        isStringArray(record.tags) &&
        typeof record.fileType === 'string' &&
        typeof record.fileSize === 'number' &&
        (record.fileName === undefined || typeof record.fileName === 'string') &&
        (record.folderId === null || typeof record.folderId === 'string') &&
        (record.visibility === undefined || isVisibility(record.visibility)) &&
        typeof record.storageMessageId === 'number' &&
        typeof record.storageFileId === 'string' &&
        typeof record.uploaderId === 'number' &&
        (record.currentVersionUploaderId === undefined ||
          typeof record.currentVersionUploaderId === 'number') &&
        typeof record.version === 'number' &&
        typeof record.downloadCount === 'number' &&
        typeof record.isDeleted === 'boolean' &&
        (record.deletedAt === null || typeof record.deletedAt === 'string') &&
        (record.deletionBatchId === undefined || typeof record.deletionBatchId === 'string')
      );
    case 'resource_version':
      return (
        record.id.startsWith('resource_version:') &&
        typeof record.resourceId === 'string' &&
        record.resourceId.startsWith('resource:') &&
        typeof record.version === 'number' &&
        Number.isSafeInteger(record.version) &&
        Number(record.version) > 0 &&
        typeof record.fileName === 'string' &&
        typeof record.fileType === 'string' &&
        typeof record.fileSize === 'number' &&
        Number.isSafeInteger(record.fileSize) &&
        Number(record.fileSize) >= 0 &&
        typeof record.storageMessageId === 'number' &&
        Number.isSafeInteger(record.storageMessageId) &&
        Number(record.storageMessageId) > 0 &&
        typeof record.storageFileId === 'string' &&
        typeof record.uploaderId === 'number' &&
        Number.isSafeInteger(record.uploaderId) &&
        (record.isDeleted === undefined || typeof record.isDeleted === 'boolean') &&
        (record.deletedAt === undefined ||
          record.deletedAt === null ||
          typeof record.deletedAt === 'string') &&
        (record.isDeleted !== true || typeof record.deletedAt === 'string')
      );
    case 'audit':
      return (
        record.id.startsWith('audit:') &&
        typeof record.actorId === 'number' &&
        typeof record.action === 'string' &&
        typeof record.targetId === 'string' &&
        typeof record.metadata === 'object' &&
        record.metadata !== null &&
        typeof record.timestamp === 'string'
      );
    case 'session':
      return (
        record.id.startsWith('session:') &&
        typeof record.telegramId === 'number' &&
        Number.isSafeInteger(record.telegramId) &&
        typeof record.expiresAt === 'number' &&
        Number.isSafeInteger(record.expiresAt) &&
        typeof record.revoked === 'boolean'
      );
    case 'assistant_usage':
      return (
        record.id === `assistant_usage:${record.telegramId}` &&
        Number.isSafeInteger(record.telegramId) &&
        Array.isArray(record.requestTimestamps) &&
        record.requestTimestamps.every(
          (timestamp) => typeof timestamp === 'string' && Number.isFinite(Date.parse(timestamp)),
        ) &&
        (record.windowStartedAt === undefined ||
          (typeof record.windowStartedAt === 'string' &&
            Number.isFinite(Date.parse(record.windowStartedAt))))
      );
    default:
      return false;
  }
}

export async function* iterateEntityRecords(): AsyncGenerator<EntityRecord> {
  let count = 0;
  for await (const message of iterateChannelHistory(getManagementChannelId())) {
    if (!message.message) continue;
    const entity = parseEntity(message.message, message.id);
    if (entity) {
      count += 1;
      yield { entity, messageId: message.id };
    }
  }
  logger.info({ count, msg: 'Finished reading entities from Telegram history' });
}

export async function getAllEntityRecords(): Promise<EntityRecord[]> {
  const records: EntityRecord[] = [];
  for await (const record of iterateEntityRecords()) {
    records.push(record);
  }
  return records;
}
