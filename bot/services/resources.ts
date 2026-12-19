/**
 * Resource management service.
 * Handles resource CRUD, search, and metadata operations.
 */

import crypto from 'crypto';
import {
  ResourceEntity,
  ResourceVersionEntity,
  AuditEntity,
  Visibility,
  generateEntityId,
} from '../models';
import { index } from '../telegram/index';
import { deleteFile, hasStoredFile } from '../telegram/storage';
import logger from '../logger';
import { NotFoundError, ValidationError, ConflictError, ForbiddenError } from '../errors';
import { uniqueDirectoryEntryName, withDirectoryLock } from './naming';
import {
  canManageResourceVisibility,
  canAccessFolder,
  canAccessResource,
  validateVisibilityAccounts,
} from './visibility';
import { withUploadAuthorization } from './users';

const creatingFileIds = new Set<string>();
const versioningResourceIds = new Set<string>();
const resourceMutationLocks = new Map<string, Promise<void>>();
const RESOURCE_PURGE_CONCURRENCY = 4;

/**
 * Create a new resource record.
 */
export async function createResource(
  title: string,
  description: string,
  tags: string[],
  fileType: string,
  fileSize: number,
  folderId: string | null,
  storageMessageId: number,
  storageFileId: string,
  uploaderId: number,
  fileName = title,
  visibility: Visibility = { mode: 'public' },
): Promise<ResourceEntity> {
  if (!title || title.trim().length === 0 || title.length > 500) {
    throw new ValidationError('Resource title is required');
  }
  if (description.length > 4000) {
    throw new ValidationError('Resource description must be 4000 characters or less');
  }
  if (!Array.isArray(tags) || tags.length > 20 || tags.some((tag) => typeof tag !== 'string')) {
    throw new ValidationError('Resource tags must be an array of at most 20 strings');
  }
  if (!Number.isInteger(fileSize) || fileSize < 0 || fileSize > 50 * 1024 * 1024) {
    throw new ValidationError('Resource file size must be an integer between 0 and 50 MB');
  }
  if (!Number.isInteger(storageMessageId) || storageMessageId <= 0 || !storageFileId) {
    throw new ValidationError('Valid Telegram storage file information is required');
  }
  if (folderId !== null && (typeof folderId !== 'string' || !folderId.trim())) {
    throw new ValidationError('Folder ID must be a non-empty ID or null');
  }
  if (typeof fileName !== 'string' || fileName.trim().length === 0 || fileName.length > 500) {
    throw new ValidationError('Resource file name must be between 1 and 500 characters');
  }
  try {
    validateVisibilityAccounts(visibility);
  } catch (error) {
    throw new ValidationError((error as Error).message);
  }

  if (checkDuplicateResource(storageFileId) || creatingFileIds.has(storageFileId)) {
    throw new ConflictError('A resource with this file already exists');
  }
  creatingFileIds.add(storageFileId);

  try {
    return await withDirectoryLock(folderId, async () => {
      if (folderId) {
        const folder = index.getFolder(folderId);
        if (!folder || folder.isDeleted || !canAccessFolder(uploaderId, folderId)) {
          throw new NotFoundError(`Active folder ${folderId} not found`);
        }
      }

      const now = new Date().toISOString();
      const resourceId = generateEntityId('resource', crypto.randomBytes(8).toString('hex'));
      const resource: ResourceEntity = {
        type: 'resource',
        id: resourceId as `resource:${string}`,
        title: uniqueDirectoryEntryName(title, folderId, undefined, 500),
        description: description.trim(),
        tags: tags.slice(0, 20),
        categoryId: null,
        fileType,
        fileSize,
        fileName: uniqueDirectoryEntryName(fileName, folderId, undefined, 500),
        folderId: folderId ? (folderId as `folder:${string}`) : null,
        visibility,
        storageMessageId,
        storageFileId,
        uploaderId,
        currentVersionUploaderId: uploaderId,
        version: 1,
        downloadCount: 0,
        isDeleted: false,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };

      await withUploadAuthorization(uploaderId, () => index.saveEntity(resource));
      await logAudit(uploaderId, 'resource.created', resource.id, {
        title: resource.title,
        fileName: resource.fileName,
        folderId,
      });

      logger.info({ resourceId: resource.id, msg: 'Resource created' });
      return resource;
    });
  } finally {
    creatingFileIds.delete(storageFileId);
  }
}

/**
 * Update resource metadata.
 */
export async function updateResource(
  resourceId: string,
  updates: Partial<
    Pick<ResourceEntity, 'title' | 'description' | 'tags' | 'categoryId' | 'folderId'>
  >,
  actorId: number,
): Promise<ResourceEntity> {
  if (
    'folderId' in updates &&
    updates.folderId !== undefined &&
    updates.folderId !== null &&
    (typeof updates.folderId !== 'string' || !updates.folderId.trim())
  ) {
    throw new ValidationError('Folder ID must be a non-empty ID or null');
  }

  const initialResource = index.getResource(resourceId);
  if (!initialResource) throw new NotFoundError(`Resource ${resourceId} not found`);
  const targetFolderId =
    updates.folderId !== undefined ? updates.folderId : initialResource.folderId;

  return withDirectoryLock(targetFolderId, () =>
    withResourceMutationLock(resourceId, async () => {
      const resource = index.getResource(resourceId);
      if (!resource) {
        throw new NotFoundError(`Resource ${resourceId} not found`);
      }
      if (!canAccessResource(actorId, resource)) {
        throw new ForbiddenError('You cannot edit a file you cannot access');
      }
      if (resource.isDeleted) {
        throw new ValidationError('Cannot update a deleted resource');
      }
      if (updates.folderId !== undefined && updates.folderId) {
        const folder = index.getFolder(updates.folderId);
        if (!folder || folder.isDeleted || !canAccessFolder(actorId, updates.folderId)) {
          throw new NotFoundError(`Active folder ${updates.folderId} not found`);
        }
      }

      if (
        'title' in updates &&
        (typeof updates.title !== 'string' ||
          updates.title.trim().length === 0 ||
          updates.title.length > 500)
      ) {
        throw new ValidationError('Resource title must be between 1 and 500 characters');
      }
      if (
        'description' in updates &&
        (typeof updates.description !== 'string' || updates.description.length > 4000)
      ) {
        throw new ValidationError('Resource description must be 4000 characters or less');
      }
      if (
        'tags' in updates &&
        (!Array.isArray(updates.tags) ||
          updates.tags.length > 20 ||
          updates.tags.some((tag) => typeof tag !== 'string' || tag.trim().length > 100))
      ) {
        throw new ValidationError(
          'Resource tags must contain at most 20 values of 100 characters or less',
        );
      }
      if (
        'categoryId' in updates &&
        updates.categoryId !== null &&
        (typeof updates.categoryId !== 'string' ||
          updates.categoryId.trim().length === 0 ||
          updates.categoryId.length > 100)
      ) {
        throw new ValidationError('Resource category must be between 1 and 100 characters');
      }

      const updatedFolderId = updates.folderId !== undefined ? updates.folderId : resource.folderId;
      const updatedTitle = updates.title !== undefined ? updates.title.trim() : resource.title;
      const updatedFileName = resource.fileName || resource.title;
      const updated: ResourceEntity = {
        ...resource,
        ...updates,
        title: uniqueDirectoryEntryName(updatedTitle, updatedFolderId, resource.id, 500),
        fileName: uniqueDirectoryEntryName(updatedFileName, updatedFolderId, resource.id, 500),
        ...(updates.description !== undefined ? { description: updates.description.trim() } : {}),
        ...(updates.tags !== undefined
          ? { tags: updates.tags.map((tag) => tag.trim()).filter(Boolean) }
          : {}),
        ...(updates.categoryId !== undefined
          ? { categoryId: updates.categoryId?.trim() || null }
          : {}),
        updatedAt: new Date().toISOString(),
      };

      await index.updateEntity(updated);
      await logAudit(actorId, 'resource.updated', resource.id, updates);

      logger.info({ resourceId: resource.id, msg: 'Resource updated' });
      return updated;
    }),
  );
}

/**
 * Soft delete a resource.
 */
export async function deleteResource(resourceId: string, actorId: number): Promise<ResourceEntity> {
  return withResourceMutationLock(resourceId, async () => {
    const resource = index.getResource(resourceId);
    if (!resource) {
      throw new NotFoundError(`Resource ${resourceId} not found`);
    }
    if (!canAccessResource(actorId, resource)) {
      throw new ForbiddenError('You cannot delete a file you cannot access');
    }
    if (resource.isDeleted) {
      throw new ValidationError('Resource is already deleted');
    }

    const now = new Date().toISOString();
    const updated: ResourceEntity = {
      ...resource,
      isDeleted: true,
      deletedAt: now,
      updatedAt: now,
    };

    await index.updateEntity(updated);
    await logAudit(actorId, 'resource.deleted', resource.id, {});

    logger.info({ resourceId: resource.id, msg: 'Resource soft-deleted' });
    return updated;
  });
}

/**
 * Restore a deleted resource.
 */
export async function restoreResource(
  resourceId: string,
  actorId: number,
): Promise<ResourceEntity> {
  const initialResource = index.getResource(resourceId);
  if (!initialResource) throw new NotFoundError(`Resource ${resourceId} not found`);

  return withDirectoryLock(initialResource.folderId, () =>
    withResourceMutationLock(resourceId, async () => {
      const resource = index.getResource(resourceId);
      if (!resource) {
        throw new NotFoundError(`Resource ${resourceId} not found`);
      }
      if (!canAccessResource(actorId, resource)) {
        throw new ForbiddenError('You cannot restore a file you cannot access');
      }
      if (!resource.isDeleted) {
        throw new ValidationError('Resource is not deleted');
      }

      if (resource.folderId) {
        const folder = index.getFolder(resource.folderId);
        if (!folder || folder.isDeleted) {
          throw new ValidationError('Restore the parent folder before restoring this resource');
        }
      }

      const updated: ResourceEntity = {
        ...resource,
        title: uniqueDirectoryEntryName(resource.title, resource.folderId, resource.id, 500),
        fileName: uniqueDirectoryEntryName(
          resource.fileName || resource.title,
          resource.folderId,
          resource.id,
          500,
        ),
        isDeleted: false,
        deletedAt: null,
        deletionBatchId: undefined,
        updatedAt: new Date().toISOString(),
      };

      await index.updateEntity(updated);
      await logAudit(actorId, 'resource.restored', resource.id, {});

      logger.info({ resourceId: resource.id, msg: 'Resource restored' });
      return updated;
    }),
  );
}

/**
 * Increment download count.
 */
export async function trackDownload(resourceId: string): Promise<ResourceEntity> {
  return withResourceMutationLock(resourceId, async () => {
    const resource = index.getResource(resourceId);
    if (!resource) {
      throw new NotFoundError(`Resource ${resourceId} not found`);
    }

    const updated: ResourceEntity = {
      ...resource,
      downloadCount: resource.downloadCount + 1,
      updatedAt: new Date().toISOString(),
    };

    await index.updateEntity(updated);
    return updated;
  });
}

/**
 * Get a resource by ID.
 */
export function getResource(resourceId: string): ResourceEntity | undefined {
  return index.getResource(resourceId);
}

/**
 * Search resources.
 */
export function searchResources(query: string): ResourceEntity[] {
  return index.searchResources(query);
}

/**
 * Get all resources.
 */
export function getAllResources(): ResourceEntity[] {
  return index.getResources().filter((r) => !r.isDeleted);
}

/**
 * Get deleted resources (recycle bin).
 */
export function getDeletedResources(): ResourceEntity[] {
  return index.getResources().filter((r) => r.isDeleted);
}

export function getDeletedResourceVersions(telegramId: number): ResourceVersionEntity[] {
  return index
    .getByType('resource_version')
    .filter((entity): entity is ResourceVersionEntity => {
      if (entity.type !== 'resource_version' || entity.isDeleted !== true) return false;
      const resource = index.getResource(entity.resourceId);
      return Boolean(resource && !resource.isDeleted && canAccessResource(telegramId, resource));
    })
    .sort((left, right) => (left.deletedAt ?? '').localeCompare(right.deletedAt ?? ''));
}

/**
 * Permanently delete a resource from PostgreSQL and the Storage Channel.
 */
export async function permanentDeleteResource(resourceId: string, actorId: number): Promise<void> {
  const resource = index.getResource(resourceId);
  if (!resource) {
    throw new NotFoundError(`Resource ${resourceId} not found`);
  }
  if (!resource.isDeleted) {
    throw new ValidationError('Resource must be soft-deleted before permanent deletion');
  }
  if (!canAccessResource(actorId, resource)) {
    throw new ForbiddenError('You cannot permanently delete a file you cannot access');
  }

  const versions = index.getResourceVersions(resourceId);
  const messageIds = new Set([
    resource.storageMessageId,
    ...versions.map((version) => version.storageMessageId),
  ]);
  const messageIdList = [...messageIds];
  for (let offset = 0; offset < messageIdList.length; offset += RESOURCE_PURGE_CONCURRENCY) {
    const batch = messageIdList.slice(offset, offset + RESOURCE_PURGE_CONCURRENCY);
    const results = await Promise.allSettled(
      batch.map(async (messageId) => {
        if (await hasStoredFile(messageId)) {
          await deleteFile(messageId);
          logger.info({
            resourceId: resource.id,
            messageId,
            msg: 'File removed from Storage Channel',
          });
        } else {
          logger.warn({
            resourceId: resource.id,
            messageId,
            msg: 'Storage file was already missing during permanent deletion',
          });
        }
      }),
    );
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (failures.length) {
      if (failures.length === 1) throw failures[0];
      throw new AggregateError(failures, 'Failed to remove stored files during permanent deletion');
    }
  }

  for (const version of versions) {
    await index.deleteEntity(version.id);
  }

  // Delete the resource metadata after its stored media has been removed.
  await index.deleteEntity(resourceId);
  await logAudit(actorId, 'resource.permanently_deleted', resource.id, {
    title: resource.title,
    storageMessageId: resource.storageMessageId,
  });

  logger.info({ resourceId: resource.id, msg: 'Resource permanently deleted' });
}

/**
 * Check if a resource with the same storage file ID already exists.
 * Used for duplicate detection before upload.
 */
export function checkDuplicateResource(storageFileId: string): ResourceEntity | undefined {
  const resources = index.getResources().filter((resource) => !resource.isDeleted);
  const historicalResources = new Set(
    index
      .getByType('resource_version')
      .filter(
        (version): version is ResourceVersionEntity =>
          version.type === 'resource_version' && version.storageFileId === storageFileId,
      )
      .map((version) => version.resourceId),
  );
  return resources.find(
    (resource) => resource.storageFileId === storageFileId || historicalResources.has(resource.id),
  );
}

/**
 * Return the complete version history, including the current file.
 */
export function getResourceVersions(resourceId: string): ResourceVersionEntity[] {
  const resource = index.getResource(resourceId);
  if (!resource) {
    throw new NotFoundError(`Resource ${resourceId} not found`);
  }

  const versions = index
    .getResourceVersions(resourceId)
    .filter((version) => version.isDeleted !== true);
  if (!versions.some((version) => version.version === resource.version)) {
    const currentVersionCreatedAt =
      resource.version === 1 ? resource.createdAt : resource.updatedAt;
    versions.push({
      type: 'resource_version',
      id: createResourceVersionId(resource.id, resource.version),
      resourceId: resource.id,
      version: resource.version,
      fileName: resource.fileName || resource.title,
      fileType: resource.fileType,
      fileSize: resource.fileSize,
      storageMessageId: resource.storageMessageId,
      storageFileId: resource.storageFileId,
      uploaderId: resource.currentVersionUploaderId ?? resource.uploaderId,
      createdAt: currentVersionCreatedAt,
      updatedAt: currentVersionCreatedAt,
    });
  }

  return versions.sort((a, b) => a.version - b.version);
}

export function getResourceVersion(
  resourceId: string,
  versionNumber: number,
): ResourceVersionEntity | undefined {
  return getResourceVersions(resourceId).find((version) => version.version === versionNumber);
}

export async function updateResourceVisibility(
  resourceId: string,
  visibility: Visibility,
  actorId: number,
): Promise<ResourceEntity> {
  const resource = index.getResource(resourceId);
  if (!resource || resource.isDeleted) {
    throw new NotFoundError(`Active resource ${resourceId} not found`);
  }
  if (!canManageResourceVisibility(actorId, resource)) {
    throw new ForbiddenError('You cannot change visibility for a file you cannot access');
  }
  try {
    validateVisibilityAccounts(visibility);
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Invalid visibility');
  }

  const updated: ResourceEntity = {
    ...resource,
    visibility,
    updatedAt: new Date().toISOString(),
  };
  await index.updateEntity(updated);
  await logAudit(actorId, 'resource.visibility_updated', resource.id, {
    visibility: visibility.mode,
    selectedAccountCount: visibility.mode === 'custom' ? visibility.userIds.length : 0,
  });
  return updated;
}

/**
 * Store the current revision before replacing it with a newly uploaded file.
 */
export async function createResourceVersion(
  resourceId: string,
  file: {
    fileName: string;
    fileType: string;
    fileSize: number;
    storageMessageId: number;
    storageFileId: string;
  },
  actorId: number,
): Promise<ResourceEntity> {
  if (versioningResourceIds.has(resourceId)) {
    await discardUncommittedVersionFile(resourceId, file.storageMessageId);
    throw new ConflictError('A new version is already being created for this resource');
  }

  versioningResourceIds.add(resourceId);

  try {
    return await withResourceMutationLock(resourceId, async () => {
      let committed = false;
      try {
        const resource = index.getResource(resourceId);
        if (!resource) {
          throw new NotFoundError(`Resource ${resourceId} not found`);
        }
        if (resource.isDeleted) {
          throw new ValidationError('Cannot create a new version of a deleted resource');
        }
        if (!canAccessResource(actorId, resource)) {
          throw new ForbiddenError('You cannot create a version of a file you cannot access');
        }
        if (
          !file.fileName ||
          file.fileName.length > 255 ||
          !file.fileType ||
          !Number.isSafeInteger(file.fileSize) ||
          file.fileSize < 0 ||
          file.fileSize > 50 * 1024 * 1024 ||
          !Number.isSafeInteger(file.storageMessageId) ||
          file.storageMessageId <= 0 ||
          !file.storageFileId
        ) {
          throw new ValidationError('Valid file metadata is required to create a resource version');
        }
        if (
          resource.storageFileId === file.storageFileId ||
          index
            .getResourceVersions(resourceId)
            .some((version) => version.storageFileId === file.storageFileId)
        ) {
          throw new ConflictError('This file is already part of the resource version history');
        }

        const now = new Date().toISOString();
        const previousVersion: ResourceVersionEntity = {
          type: 'resource_version',
          id: createResourceVersionId(resource.id, resource.version),
          resourceId: resource.id,
          version: resource.version,
          fileName: resource.fileName || resource.title,
          fileType: resource.fileType,
          fileSize: resource.fileSize,
          storageMessageId: resource.storageMessageId,
          storageFileId: resource.storageFileId,
          uploaderId: resource.currentVersionUploaderId ?? resource.uploaderId,
          createdAt: resource.version === 1 ? resource.createdAt : resource.updatedAt,
          updatedAt: now,
        };

        const updated: ResourceEntity = {
          ...resource,
          fileName: file.fileName,
          fileType: file.fileType,
          fileSize: file.fileSize,
          storageMessageId: file.storageMessageId,
          storageFileId: file.storageFileId,
          currentVersionUploaderId: actorId,
          version: resource.version + 1,
          updatedAt: now,
        };

        await withUploadAuthorization(actorId, async () => {
          await index.saveEntity(previousVersion);
          await index.updateEntity(updated);
        });
        committed = true;
        await logAudit(actorId, 'resource.versioned', resource.id, {
          newVersion: updated.version,
          previousVersion: resource.version,
          fileName: file.fileName,
        });

        logger.info({
          resourceId: resource.id,
          version: updated.version,
          msg: 'Resource version created',
        });
        return updated;
      } catch (error) {
        if (!committed) {
          await discardUncommittedVersionFile(resourceId, file.storageMessageId);
        }
        throw error;
      }
    });
  } finally {
    versioningResourceIds.delete(resourceId);
  }
}

export async function deleteResourceVersion(
  resourceId: string,
  versionNumber: number,
  actorId: number,
): Promise<ResourceVersionEntity> {
  return withResourceMutationLock(resourceId, async () => {
    const resource = index.getResource(resourceId);
    if (!resource || resource.isDeleted) {
      throw new NotFoundError(`Active resource ${resourceId} not found`);
    }
    if (!canAccessResource(actorId, resource)) {
      throw new ForbiddenError('You cannot delete a version of a file you cannot access');
    }
    const version = index
      .getResourceVersions(resourceId)
      .find((item) => item.version === versionNumber);
    if (!version) throw new NotFoundError(`Resource version ${versionNumber} not found`);
    if (version.version === resource.version) {
      throw new ValidationError('The current version cannot be deleted independently');
    }
    if (version.isDeleted) {
      throw new ValidationError('Resource version is already in the recycle bin');
    }

    const now = new Date().toISOString();
    const deleted: ResourceVersionEntity = {
      ...version,
      isDeleted: true,
      deletedAt: now,
      updatedAt: now,
    };
    await index.updateEntity(deleted);
    await logAudit(actorId, 'resource.version_deleted', resource.id, {
      version: version.version,
    });
    logger.info({
      resourceId,
      version: version.version,
      msg: 'Resource version moved to recycle bin',
    });
    return deleted;
  });
}

export async function restoreResourceVersion(
  resourceId: string,
  versionNumber: number,
  actorId: number,
): Promise<ResourceVersionEntity> {
  return withResourceMutationLock(resourceId, async () => {
    const resource = index.getResource(resourceId);
    if (!resource || resource.isDeleted) {
      throw new NotFoundError(`Active resource ${resourceId} not found`);
    }
    if (!canAccessResource(actorId, resource)) {
      throw new ForbiddenError('You cannot restore a version of a file you cannot access');
    }
    const version = index
      .getResourceVersions(resourceId)
      .find((item) => item.version === versionNumber);
    if (!version) throw new NotFoundError(`Resource version ${versionNumber} not found`);
    if (!version.isDeleted) throw new ValidationError('Resource version is not deleted');

    const restored: ResourceVersionEntity = {
      ...version,
      isDeleted: false,
      deletedAt: null,
      updatedAt: new Date().toISOString(),
    };
    await index.updateEntity(restored);
    await logAudit(actorId, 'resource.version_restored', resource.id, {
      version: version.version,
    });
    logger.info({ resourceId, version: version.version, msg: 'Resource version restored' });
    return restored;
  });
}

export async function permanentlyDeleteResourceVersion(
  resourceId: string,
  versionNumber: number,
  actorId: number,
): Promise<void> {
  await withResourceMutationLock(resourceId, async () => {
    const resource = index.getResource(resourceId);
    if (!resource || resource.isDeleted) {
      throw new NotFoundError(`Active resource ${resourceId} not found`);
    }
    if (!canAccessResource(actorId, resource)) {
      throw new ForbiddenError(
        'You cannot permanently delete a version of a file you cannot access',
      );
    }
    const version = index
      .getResourceVersions(resourceId)
      .find((item) => item.version === versionNumber);
    if (!version) throw new NotFoundError(`Resource version ${versionNumber} not found`);
    if (version.version === resource.version) {
      throw new ValidationError('The current version cannot be deleted independently');
    }
    if (!version.isDeleted) {
      throw new ValidationError(
        'Resource version must be in the recycle bin before permanent deletion',
      );
    }

    if (await hasStoredFile(version.storageMessageId)) {
      await deleteFile(version.storageMessageId);
    } else {
      logger.warn({
        resourceId,
        version: version.version,
        msg: 'Storage file was already missing during version deletion',
      });
    }
    await index.deleteEntity(version.id);
    await logAudit(actorId, 'resource.version_permanently_deleted', resource.id, {
      version: version.version,
    });
    logger.info({
      resourceId,
      version: version.version,
      msg: 'Resource version permanently deleted',
    });
  });
}

async function discardUncommittedVersionFile(resourceId: string, messageId: number): Promise<void> {
  try {
    await deleteFile(messageId);
  } catch (cleanupError) {
    logger.error({
      err: cleanupError,
      resourceId,
      messageId,
      msg: 'Failed to remove an uncommitted resource version from Storage Channel',
    });
  }
}

async function withResourceMutationLock<T>(
  resourceId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = resourceMutationLocks.get(resourceId);
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  resourceMutationLocks.set(resourceId, current);
  await previous;

  try {
    return await operation();
  } finally {
    release();
    if (resourceMutationLocks.get(resourceId) === current) {
      resourceMutationLocks.delete(resourceId);
    }
  }
}

function createResourceVersionId(
  resourceId: string,
  version: number,
): `resource_version:${string}` {
  return `resource_version:${resourceId.slice('resource:'.length)}-${version}`;
}

/**
 * Log an audit record.
 */
async function logAudit(
  actorId: number,
  action: string,
  targetId: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  const now = new Date().toISOString();
  const audit: AuditEntity = {
    type: 'audit',
    id: `audit:${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    actorId,
    action,
    targetId,
    metadata,
    timestamp: now,
    createdAt: now,
    updatedAt: now,
  };

  await index.saveEntity(audit);
}
