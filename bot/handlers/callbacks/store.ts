import { Bot, Context, InlineKeyboard } from 'grammy';
import { loadConfig } from '../../config';
import logger from '../../logger';
import {
  getUserById,
  canAccessStore,
  promoteUser,
  demoteUser,
  updateUserPermissions,
  suspendUser,
  blockUser,
  unblockUser,
  addFavorite,
  removeFavorite,
} from '../../services/users';
import {
  deleteResource,
  getResource,
  getResourceVersion,
  deleteResourceVersion,
  restoreResourceVersion,
  permanentlyDeleteResourceVersion,
  trackDownload,
  restoreResource,
  permanentDeleteResource,
} from '../../services/resources';
import {
  deleteFolder,
  moveFolder,
  permanentDeleteFolder,
  restoreFolder,
} from '../../services/folders';
import { AVAILABLE_PERMISSIONS, hasPermission } from '../../services/permissions';
import { canAccessFolder, canAccessResource, canAccessResourceId } from '../../services/visibility';
import { index } from '../../telegram/index';
import { textActionState } from '../state';
import { promptForUpload } from '../uploads';
import {
  folderIdFromToken,
  getAdminKeyboard,
  isAdminUser,
  promptForText,
  renderScreen,
  resourceIdFromToken,
  showAdminFolder,
  showAdminFolders,
  showAdminPermissions,
  showAdminResources,
  showAdminUser,
  showAdminUsers,
  showAssistantUsageOverview,
  showAuditLogs,
  showBrowse,
  showFavorites,
  showHome,
  showLastSearchResults,
  showPendingRequests,
  showRecycleBin,
  showResource,
} from '../screens';

const config = loadConfig();

export function registerStoreCallbacks(bot: Bot<Context>): void {
  /**
   * Inline store and admin actions.
   */
  bot.on('callback_query:data', async (ctx, next) => {
    const data = ctx.callbackQuery.data;
    const user = ctx.from;
    if (!user) return next();

    const isLibraryAction = data.startsWith('lib:');
    const isAdminLibraryAction =
      data === 'admin:home' ||
      data === 'admin:requests' ||
      data.startsWith('admin:requests:') ||
      data === 'admin:resources' ||
      data.startsWith('admin:resources:') ||
      data === 'admin:folders' ||
      data.startsWith('admin:folders:') ||
      data === 'admin:recycle' ||
      data.startsWith('admin:recycle:') ||
      data === 'admin:audit' ||
      data.startsWith('admin:audit:') ||
      data === 'admin:usage' ||
      data.startsWith('admin:usage:') ||
      data === 'admin:users' ||
      data.startsWith('admin:users:');
    if (!isLibraryAction && !isAdminLibraryAction) return next();

    await ctx.answerCallbackQuery();

    if (isAdminLibraryAction && !isAdminUser(user.id)) {
      await ctx.reply('❌ You do not have permission to use admin tools.');
      return;
    }
    if (isLibraryAction && !canAccessStore(user.id) && data !== 'lib:noop') {
      await ctx.reply('❌ Your account does not have access to MiniStore.');
      return;
    }

    if (data === 'lib:noop') return;
    if (data === 'lib:home') return showHome(ctx);
    if (data === 'lib:browse:root') return showBrowse(ctx, null);
    if (data.startsWith('lib:b:')) {
      const [, , target, pageText, sortText] = data.split(':');
      return showBrowse(
        ctx,
        target === 'root' ? null : folderIdFromToken(target),
        Number(pageText || 0),
        sortText === 'r' ? 'recent' : 'name',
      );
    }
    if (data === 'lib:search') {
      return promptForText(ctx, { type: 'search' }, 'Send a search phrase to find files.');
    }
    if (data.startsWith('lib:search-results:')) {
      return showLastSearchResults(ctx, data.slice('lib:search-results:'.length));
    }
    if (data === 'lib:favorites') return showFavorites(ctx);
    if (data === 'lib:profile') {
      const account = getUserById(user.id);
      const displayName =
        [account?.firstName, account?.lastName].filter(Boolean).join(' ') ||
        account?.username ||
        String(user.id);
      const keyboard = new InlineKeyboard()
        .text('📂 Browse files', 'lib:browse:root')
        .text('⭐ Favorites', 'lib:favorites')
        .row();
      if (isAdminUser(user.id)) {
        keyboard.text('⚙️ Admin tools', 'admin:home').text('← Menu', 'lib:home');
      } else {
        keyboard.text('← Menu', 'lib:home');
      }
      return renderScreen(
        ctx,
        `${displayName}\nRole: ${account?.role || (user.id === config.ownerId ? 'owner' : 'user')}\nStatus: ${account?.status || 'active'}\nTelegram ID: ${user.id}`,
        keyboard,
      );
    }

    if (data.startsWith('lib:browse:')) {
      const target = data.slice('lib:browse:'.length);
      return showBrowse(ctx, target === 'root' ? null : folderIdFromToken(target));
    }
    if (data.startsWith('lib:page:')) {
      const [, , target, pageText, sortText] = data.split(':');
      return showBrowse(
        ctx,
        target === 'root' ? null : folderIdFromToken(target),
        Number(pageText || 0),
        sortText === 'recent' ? 'recent' : 'name',
      );
    }
    if (data.startsWith('lib:sort:')) {
      const [, , target, sortText] = data.split(':');
      return showBrowse(
        ctx,
        target === 'root' ? null : folderIdFromToken(target),
        0,
        sortText === 'recent' ? 'recent' : 'name',
      );
    }
    if (data.startsWith('lib:resource:')) {
      const [resourceAction, back] = data.split('|', 2);
      return showResource(
        ctx,
        resourceIdFromToken(resourceAction.slice('lib:resource:'.length)),
        back,
      );
    }
    if (data.startsWith('lib:download:')) {
      const resourceId = resourceIdFromToken(data.slice('lib:download:'.length));
      const resource = getResource(resourceId);
      if (!resource || resource.isDeleted || !canAccessResource(user.id, resource) || !ctx.chat) {
        return renderScreen(
          ctx,
          'This file is unavailable.',
          new InlineKeyboard().text('← Menu', 'lib:home'),
        );
      }
      await ctx.api.copyMessage(ctx.chat.id, config.storageChannelId, resource.storageMessageId);
      await trackDownload(resource.id);
      return;
    }
    if (data.startsWith('lib:download-version:')) {
      const [, , resourceToken, versionText] = data.split(':');
      const resourceId = resourceIdFromToken(resourceToken);
      const resource = getResource(resourceId);
      const versionNumber = Number(versionText);
      const version = Number.isSafeInteger(versionNumber)
        ? getResourceVersion(resourceId, versionNumber)
        : undefined;
      if (
        !resource ||
        resource.isDeleted ||
        !canAccessResource(user.id, resource) ||
        !version ||
        !ctx.chat
      ) {
        return ctx.reply('This file version is unavailable.', {
          reply_markup: new InlineKeyboard().text(
            '← File details',
            `lib:resource:${resourceId.slice('resource:'.length)}`,
          ),
        });
      }
      await ctx.api.copyMessage(ctx.chat.id, config.storageChannelId, version.storageMessageId);
      await trackDownload(resource.id);
      return;
    }
    if (data.startsWith('lib:version-page:')) {
      const [, , resourceToken, pageText] = data.split(':');
      return showResource(
        ctx,
        resourceIdFromToken(resourceToken),
        undefined,
        Number(pageText || 0),
      );
    }
    if (data.startsWith('lib:version-delete-confirm:')) {
      if (!hasPermission(user.id, 'delete_resources')) {
        return ctx.reply('You do not have permission to delete file versions.');
      }
      const [, , resourceToken, versionText, pageText] = data.split(':');
      const resourceId = resourceIdFromToken(resourceToken);
      const versionNumber = Number(versionText);
      const resource = getResource(resourceId);
      const version =
        Number.isSafeInteger(versionNumber) && resource
          ? getResourceVersion(resourceId, versionNumber)
          : undefined;
      if (!resource || resource.isDeleted || !canAccessResource(user.id, resource) || !version) {
        return ctx.reply('This file version is unavailable.');
      }
      await deleteResourceVersion(resourceId, versionNumber, user.id);
      const page = Number(pageText || 0);
      return showResource(ctx, resourceId, undefined, Number.isSafeInteger(page) ? page : 0);
    }
    if (data.startsWith('lib:version-delete:')) {
      if (!hasPermission(user.id, 'delete_resources')) {
        return ctx.reply('You do not have permission to delete file versions.');
      }
      const [, , resourceToken, versionText, pageText] = data.split(':');
      const resourceId = resourceIdFromToken(resourceToken);
      const versionNumber = Number(versionText);
      const resource = getResource(resourceId);
      const version =
        Number.isSafeInteger(versionNumber) && resource
          ? getResourceVersion(resourceId, versionNumber)
          : undefined;
      if (!resource || resource.isDeleted || !canAccessResource(user.id, resource) || !version) {
        return ctx.reply('This file version is unavailable.');
      }
      const keyboard = new InlineKeyboard()
        .text(
          'Move version to recycle bin',
          `lib:version-delete-confirm:${resourceId.slice('resource:'.length)}:${versionNumber}:${pageText || 0}`,
        )
        .row()
        .text(
          'Cancel',
          `lib:version-page:${resourceId.slice('resource:'.length)}:${pageText || 0}`,
        );
      return renderScreen(
        ctx,
        `Move version ${versionNumber} (${version.fileName}) to the recycle bin? The current file and other versions will remain.`,
        keyboard,
      );
    }
    if (data.startsWith('lib:trash-version:')) {
      if (!hasPermission(user.id, 'delete_resources')) {
        return ctx.reply('You do not have permission to manage the recycle bin.');
      }
      const [, , resourceToken, versionText] = data.split(':');
      const resourceId = resourceIdFromToken(resourceToken);
      const versionNumber = Number(versionText);
      const resource = getResource(resourceId);
      const version =
        Number.isSafeInteger(versionNumber) && resource
          ? index
              .getResourceVersions(resourceId)
              .find((item) => item.version === versionNumber && item.isDeleted)
          : undefined;
      if (!resource || resource.isDeleted || !canAccessResource(user.id, resource) || !version) {
        return ctx.reply('This file version is unavailable.');
      }
      const keyboard = new InlineKeyboard()
        .text(
          '♻️ Restore version',
          `lib:restore-version:${resourceId.slice('resource:'.length)}:${versionNumber}`,
        )
        .text(
          'Delete permanently',
          `lib:purge-version:${resourceId.slice('resource:'.length)}:${versionNumber}`,
        )
        .row()
        .text('← Recycle bin', 'admin:recycle');
      return renderScreen(
        ctx,
        `🗑️ ${resource.title} · v${version.version}\n${version.fileName}\nDeleted ${version.deletedAt ?? 'date unavailable'}`,
        keyboard,
      );
    }
    if (data.startsWith('lib:restore-version:')) {
      if (!hasPermission(user.id, 'delete_resources')) {
        return ctx.reply('You do not have permission to restore file versions.');
      }
      const [, , resourceToken, versionText] = data.split(':');
      const resourceId = resourceIdFromToken(resourceToken);
      const versionNumber = Number(versionText);
      if (!Number.isSafeInteger(versionNumber))
        return ctx.reply('This file version is unavailable.');
      await restoreResourceVersion(resourceId, versionNumber, user.id);
      return showRecycleBin(ctx);
    }
    if (data.startsWith('lib:purge-version-confirm:')) {
      if (!hasPermission(user.id, 'delete_resources')) {
        return ctx.reply('You do not have permission to permanently delete file versions.');
      }
      const [, , resourceToken, versionText] = data.split(':');
      const resourceId = resourceIdFromToken(resourceToken);
      const versionNumber = Number(versionText);
      if (!Number.isSafeInteger(versionNumber))
        return ctx.reply('This file version is unavailable.');
      try {
        await permanentlyDeleteResourceVersion(resourceId, versionNumber, user.id);
      } catch {
        logger.error({
          resourceId,
          version: versionNumber,
          msg: 'Failed to permanently delete resource version; it remains in the recycle bin',
        });
        return ctx.reply(
          'Could not permanently delete this version. It remains in the recycle bin. Verify the owner account can delete messages in both Telegram channels, then retry.',
        );
      }
      return showRecycleBin(ctx);
    }
    if (data.startsWith('lib:purge-version:')) {
      if (!hasPermission(user.id, 'delete_resources')) {
        return ctx.reply('You do not have permission to permanently delete file versions.');
      }
      const [, , resourceToken, versionText] = data.split(':');
      const resourceId = resourceIdFromToken(resourceToken);
      const versionNumber = Number(versionText);
      const resource = getResource(resourceId);
      const version =
        Number.isSafeInteger(versionNumber) && resource
          ? index
              .getResourceVersions(resourceId)
              .find((item) => item.version === versionNumber && item.isDeleted)
          : undefined;
      if (!resource || resource.isDeleted || !canAccessResource(user.id, resource) || !version) {
        return ctx.reply('This file version is unavailable.');
      }
      const keyboard = new InlineKeyboard()
        .text(
          'Confirm permanent deletion',
          `lib:purge-version-confirm:${resourceId.slice('resource:'.length)}:${versionNumber}`,
        )
        .row()
        .text(
          'Cancel',
          `lib:trash-version:${resourceId.slice('resource:'.length)}:${versionNumber}`,
        );
      return renderScreen(
        ctx,
        `Permanently delete version ${versionNumber} of "${resource.title}"? This cannot be undone.`,
        keyboard,
      );
    }
    if (data.startsWith('lib:favorite:')) {
      const resourceId = resourceIdFromToken(data.slice('lib:favorite:'.length));
      const resource = getResource(resourceId);
      if (!resource || resource.isDeleted || !canAccessResource(user.id, resource)) {
        return ctx.reply('This file is unavailable.');
      }
      const isFavorite = getUserById(user.id)?.favorites.includes(resourceId) ?? false;
      if (isFavorite) await removeFavorite(user.id, resourceId);
      else await addFavorite(user.id, resourceId);
      return showResource(ctx, resourceId);
    }
    if (data.startsWith('lib:upload:')) {
      const target = data.slice('lib:upload:'.length);
      if (!hasPermission(user.id, 'upload_resources'))
        return ctx.reply('You do not have permission to upload files.');
      const folderId = target === 'root' ? null : folderIdFromToken(target);
      if (folderId && !canAccessFolder(user.id, folderId)) {
        return ctx.reply('You cannot upload to a folder you cannot access.');
      }
      return promptForUpload(ctx, user.id, {
        type: 'new',
        folderId,
      });
    }
    if (data.startsWith('lib:version:')) {
      if (!hasPermission(user.id, 'upload_resources'))
        return ctx.reply('You do not have permission to upload versions.');
      const resourceId = resourceIdFromToken(data.slice('lib:version:'.length));
      const resource = getResource(resourceId);
      if (!resource || resource.isDeleted || !canAccessResource(user.id, resource)) {
        return ctx.reply('This file is unavailable.');
      }
      return promptForUpload(ctx, user.id, { type: 'version', resourceId });
    }
    if (data.startsWith('lib:folder-create:')) {
      if (!hasPermission(user.id, 'manage_folders'))
        return ctx.reply('You do not have permission to manage folders.');
      const target = data.slice('lib:folder-create:'.length);
      const parentId = target === 'root' ? null : folderIdFromToken(target);
      if (parentId && !canAccessFolder(user.id, parentId)) {
        return ctx.reply('You cannot create a folder inside a folder you cannot access.');
      }
      return promptForText(ctx, { type: 'folder-create', parentId }, 'Send the new folder name.');
    }
    if (data.startsWith('lib:folder-rename:')) {
      if (!hasPermission(user.id, 'manage_folders'))
        return ctx.reply('You do not have permission to manage folders.');
      const folderId = folderIdFromToken(data.slice('lib:folder-rename:'.length));
      const folder = index.getFolder(folderId);
      if (!folder || folder.isDeleted || !canAccessFolder(user.id, folderId))
        return ctx.reply('That folder is no longer available.');
      return promptForText(
        ctx,
        { type: 'folder-rename', folderId },
        `Send a new name for "${folder.name}".`,
      );
    }
    if (data.startsWith('lib:folder:')) {
      return showAdminFolder(ctx, folderIdFromToken(data.slice('lib:folder:'.length)));
    }
    if (data.startsWith('lib:folder-move:')) {
      const folderId = folderIdFromToken(data.slice('lib:folder-move:'.length));
      const folder = index.getFolder(folderId);
      if (
        !folder ||
        folder.isDeleted ||
        !hasPermission(user.id, 'manage_folders') ||
        !canAccessFolder(user.id, folderId)
      )
        return;
      const folderToken = folder.id.slice('folder:'.length);
      const keyboard = new InlineKeyboard()
        .text('Root', `lib:folder-move-to:${folderToken}|root`)
        .row();
      for (const target of index
        .getFolders()
        .filter(
          (item) => !item.isDeleted && item.id !== folderId && canAccessFolder(user.id, item.id),
        )
        .slice(0, 20)) {
        keyboard
          .text(
            `📁 ${target.name}`.slice(0, 50),
            `lib:folder-move-to:${folderToken}|${target.id.slice('folder:'.length)}`,
          )
          .row();
      }
      keyboard.text('Cancel', `lib:folder:${folderToken}`);
      return renderScreen(ctx, `Move "${folder.name}" to:`, keyboard);
    }
    if (data.startsWith('lib:folder-move-to:')) {
      if (!hasPermission(user.id, 'manage_folders'))
        return ctx.reply('You do not have permission to move folders.');
      const [folderId, target] = data.slice('lib:folder-move-to:'.length).split('|');
      if (!folderId || !target) return;
      const sourceFolderId = folderIdFromToken(folderId);
      const targetFolderId = target === 'root' ? null : folderIdFromToken(target);
      if (
        !canAccessFolder(user.id, sourceFolderId) ||
        (targetFolderId && !canAccessFolder(user.id, targetFolderId))
      ) {
        return ctx.reply('You cannot move folders you cannot access.');
      }
      await moveFolder(sourceFolderId, targetFolderId, user.id);
      return showAdminFolder(ctx, folderIdFromToken(folderId));
    }
    if (data.startsWith('lib:folder-delete:')) {
      if (
        !hasPermission(user.id, 'manage_folders') ||
        !hasPermission(user.id, 'delete_resources')
      ) {
        return ctx.reply('You do not have permission to delete folders.');
      }
      const folderId = folderIdFromToken(data.slice('lib:folder-delete:'.length));
      const folder = index.getFolder(folderId);
      if (!folder || folder.isDeleted || !canAccessFolder(user.id, folderId)) return;
      const keyboard = new InlineKeyboard()
        .text('Confirm delete', `lib:folder-delete-confirm:${folderId}`)
        .text('Cancel', `lib:folder:${folderId}`);
      return renderScreen(
        ctx,
        `Move "${folder.name}" and its contents to the recycle bin?`,
        keyboard,
      );
    }
    if (data.startsWith('lib:folder-delete-confirm:')) {
      if (
        !hasPermission(user.id, 'manage_folders') ||
        !hasPermission(user.id, 'delete_resources')
      ) {
        return ctx.reply('You do not have permission to delete folders.');
      }
      const folderId = folderIdFromToken(data.slice('lib:folder-delete-confirm:'.length));
      if (!canAccessFolder(user.id, folderId)) {
        return ctx.reply('You cannot delete a folder you cannot access.');
      }
      await deleteFolder(folderId, user.id);
      return showAdminFolders(ctx);
    }
    if (data.startsWith('lib:resource-rename:')) {
      if (!hasPermission(user.id, 'upload_resources'))
        return ctx.reply('You do not have permission to edit files.');
      const resourceId = resourceIdFromToken(data.slice('lib:resource-rename:'.length));
      const resource = getResource(resourceId);
      if (!resource || resource.isDeleted || !canAccessResource(user.id, resource)) return;
      return promptForText(
        ctx,
        { type: 'resource-rename', resourceId },
        `Send a new title for "${resource.title}".`,
      );
    }
    if (data.startsWith('lib:resource-edit:')) {
      if (!hasPermission(user.id, 'upload_resources')) {
        return ctx.reply('You do not have permission to edit file metadata.');
      }
      const resourceId = resourceIdFromToken(data.slice('lib:resource-edit:'.length));
      const resource = getResource(resourceId);
      if (!resource || resource.isDeleted || !canAccessResource(user.id, resource)) {
        return ctx.reply('That file is no longer available.', {
          reply_markup: new InlineKeyboard().text('← Resources', 'admin:resources'),
        });
      }
      const token = resource.id.slice('resource:'.length);
      const keyboard = new InlineKeyboard()
        .text('Title', `lib:resource-rename:${token}`)
        .text('Description', `lib:resource-description:${token}`)
        .row()
        .text('Tags', `lib:resource-tags:${token}`)
        .text('Category', `lib:resource-category:${token}`)
        .row()
        .text('← File details', `lib:resource:${token}`);
      return renderScreen(ctx, `Edit metadata for "${resource.title}"`, keyboard);
    }
    if (data.startsWith('lib:resource-description:')) {
      if (!hasPermission(user.id, 'upload_resources')) {
        return ctx.reply('You do not have permission to edit file metadata.');
      }
      const resourceId = resourceIdFromToken(data.slice('lib:resource-description:'.length));
      if (!canAccessResourceId(user.id, resourceId)) {
        return ctx.reply('This file is unavailable.');
      }
      return promptForText(
        ctx,
        { type: 'resource-description', resourceId },
        'Send a description (up to 4000 characters), or send - to clear it.',
      );
    }
    if (data.startsWith('lib:resource-tags:')) {
      if (!hasPermission(user.id, 'upload_resources')) {
        return ctx.reply('You do not have permission to edit file metadata.');
      }
      const resourceId = resourceIdFromToken(data.slice('lib:resource-tags:'.length));
      if (!canAccessResourceId(user.id, resourceId)) {
        return ctx.reply('This file is unavailable.');
      }
      return promptForText(
        ctx,
        { type: 'resource-tags', resourceId },
        'Send comma-separated tags (up to 20, each up to 100 characters), or send - to clear them.',
      );
    }
    if (data.startsWith('lib:resource-category:')) {
      if (!hasPermission(user.id, 'upload_resources')) {
        return ctx.reply('You do not have permission to edit file metadata.');
      }
      const resourceId = resourceIdFromToken(data.slice('lib:resource-category:'.length));
      if (!canAccessResourceId(user.id, resourceId)) {
        return ctx.reply('This file is unavailable.');
      }
      return promptForText(
        ctx,
        { type: 'resource-category', resourceId },
        'Send a category label (up to 100 characters), or send - to clear it.',
      );
    }
    if (data.startsWith('lib:resource-delete:')) {
      if (!hasPermission(user.id, 'delete_resources'))
        return ctx.reply('You do not have permission to delete files.');
      const resourceId = resourceIdFromToken(data.slice('lib:resource-delete:'.length));
      const resource = getResource(resourceId);
      if (!resource || resource.isDeleted || !canAccessResource(user.id, resource)) return;
      const keyboard = new InlineKeyboard()
        .text(
          'Confirm delete',
          `lib:resource-delete-confirm:${resourceId.slice('resource:'.length)}`,
        )
        .text('Cancel', `lib:resource:${resourceId}`);
      return renderScreen(ctx, `Move "${resource.title}" to the recycle bin?`, keyboard);
    }
    if (data.startsWith('lib:resource-delete-confirm:')) {
      if (!hasPermission(user.id, 'delete_resources'))
        return ctx.reply('You do not have permission to delete files.');
      const resourceId = resourceIdFromToken(data.slice('lib:resource-delete-confirm:'.length));
      const resource = getResource(resourceId);
      if (!resource || !canAccessResource(user.id, resource)) {
        return ctx.reply('This file is unavailable.');
      }
      await deleteResource(resourceId, user.id);
      return showAdminResources(ctx);
    }
    if (data.startsWith('lib:trash-resource:')) {
      if (!hasPermission(user.id, 'delete_resources'))
        return ctx.reply('You do not have permission to manage the recycle bin.');
      const resourceId = resourceIdFromToken(data.slice('lib:trash-resource:'.length));
      const resource = getResource(resourceId);
      if (!resource?.isDeleted || !canAccessResource(user.id, resource)) return;
      const keyboard = new InlineKeyboard()
        .text('♻️ Restore', `lib:restore-resource:${resourceId.slice('resource:'.length)}`)
        .text('Delete permanently', `lib:purge-resource:${resourceId.slice('resource:'.length)}`)
        .row()
        .text('← Recycle bin', 'admin:recycle');
      return renderScreen(
        ctx,
        `📄 ${resource.title}\nDeleted ${resource.deletedAt || ''}`,
        keyboard,
      );
    }
    if (data.startsWith('lib:restore-resource:')) {
      if (!hasPermission(user.id, 'delete_resources'))
        return ctx.reply('You do not have permission to restore files.');
      const resourceId = resourceIdFromToken(data.slice('lib:restore-resource:'.length));
      const resource = getResource(resourceId);
      if (!resource || !canAccessResource(user.id, resource)) {
        return ctx.reply('This file is unavailable.');
      }
      await restoreResource(resourceId, user.id);
      return showRecycleBin(ctx);
    }
    if (data.startsWith('lib:purge-resource:')) {
      if (!hasPermission(user.id, 'delete_resources'))
        return ctx.reply('You do not have permission to permanently delete files.');
      const resourceId = resourceIdFromToken(data.slice('lib:purge-resource:'.length));
      const resource = getResource(resourceId);
      if (!resource || !resource.isDeleted || !canAccessResource(user.id, resource)) {
        return ctx.reply('This file is unavailable.');
      }
      const keyboard = new InlineKeyboard()
        .text(
          'Confirm permanent delete',
          `lib:purge-resource-confirm:${resourceId.slice('resource:'.length)}`,
        )
        .row()
        .text('Cancel', `lib:trash-resource:${resourceId.slice('resource:'.length)}`);
      return renderScreen(
        ctx,
        'Permanently delete this file and its versions? This cannot be undone.',
        keyboard,
      );
    }
    if (data.startsWith('lib:purge-resource-confirm:')) {
      if (!hasPermission(user.id, 'delete_resources'))
        return ctx.reply('You do not have permission to permanently delete files.');
      const resourceId = resourceIdFromToken(data.slice('lib:purge-resource-confirm:'.length));
      const resource = getResource(resourceId);
      if (!resource || !resource.isDeleted || !canAccessResource(user.id, resource)) {
        return ctx.reply('This file is unavailable.');
      }
      await permanentDeleteResource(resourceId, user.id);
      return showRecycleBin(ctx);
    }
    if (data.startsWith('lib:trash-folder:')) {
      if (
        !hasPermission(user.id, 'delete_resources') ||
        !hasPermission(user.id, 'manage_folders')
      ) {
        return ctx.reply('You do not have permission to manage deleted folders.');
      }
      const folderId = folderIdFromToken(data.slice('lib:trash-folder:'.length));
      const folder = index.getFolder(folderId);
      if (!folder?.isDeleted || !canAccessFolder(user.id, folderId)) return;
      const keyboard = new InlineKeyboard()
        .text('♻️ Restore tree', `lib:restore-folder:${folderId.slice('folder:'.length)}`)
        .text('Delete permanently', `lib:purge-folder:${folderId.slice('folder:'.length)}`)
        .row()
        .text('← Recycle bin', 'admin:recycle');
      return renderScreen(ctx, `📁 ${folder.name}\nDeleted ${folder.deletedAt || ''}`, keyboard);
    }
    if (data.startsWith('lib:restore-folder:')) {
      if (
        !hasPermission(user.id, 'delete_resources') ||
        !hasPermission(user.id, 'manage_folders')
      ) {
        return ctx.reply('You do not have permission to restore folders.');
      }
      const folderId = folderIdFromToken(data.slice('lib:restore-folder:'.length));
      if (!canAccessFolder(user.id, folderId)) {
        return ctx.reply('This folder is unavailable.');
      }
      await restoreFolder(folderId, user.id);
      return showRecycleBin(ctx);
    }
    if (data.startsWith('lib:purge-folder:')) {
      if (
        !hasPermission(user.id, 'delete_resources') ||
        !hasPermission(user.id, 'manage_folders')
      ) {
        return ctx.reply('You do not have permission to permanently delete folders.');
      }
      const folderId = folderIdFromToken(data.slice('lib:purge-folder:'.length));
      if (!canAccessFolder(user.id, folderId)) {
        return ctx.reply('This folder is unavailable.');
      }
      const keyboard = new InlineKeyboard()
        .text(
          'Confirm permanent delete',
          `lib:purge-folder-confirm:${folderId.slice('folder:'.length)}`,
        )
        .row()
        .text('Cancel', `lib:trash-folder:${folderId.slice('folder:'.length)}`);
      return renderScreen(
        ctx,
        'Permanently delete this folder tree and all files in it? This cannot be undone.',
        keyboard,
      );
    }
    if (data.startsWith('lib:purge-folder-confirm:')) {
      if (
        !hasPermission(user.id, 'delete_resources') ||
        !hasPermission(user.id, 'manage_folders')
      ) {
        return ctx.reply('You do not have permission to permanently delete folders.');
      }
      const folderId = folderIdFromToken(data.slice('lib:purge-folder-confirm:'.length));
      if (!canAccessFolder(user.id, folderId)) {
        return ctx.reply('This folder is unavailable.');
      }
      await permanentDeleteFolder(folderId, user.id);
      return showRecycleBin(ctx);
    }
    if (data.startsWith('lib:user:')) {
      if (!hasPermission(user.id, 'manage_users'))
        return ctx.reply('You do not have permission to manage users.');
      return showAdminUser(ctx, Number(data.slice('lib:user:'.length)));
    }
    if (data.startsWith('lib:user-action:')) {
      const [, , action, targetValue] = data.split(':');
      const targetId = Number(targetValue);
      if (!Number.isSafeInteger(targetId)) return;
      if (user.id !== config.ownerId) return ctx.reply('Only the owner can change user roles.');
      if (action === 'promote') await promoteUser(targetId, 'admin', user.id);
      else if (action === 'demote') await demoteUser(targetId, 'user', user.id);
      else if (action === 'suspend') await suspendUser(targetId, user.id);
      else if (action === 'block') await blockUser(targetId, user.id);
      else if (action === 'unblock') await unblockUser(targetId, user.id);
      return showAdminUser(ctx, targetId);
    }
    if (data.startsWith('lib:permissions:')) {
      if (user.id !== config.ownerId)
        return ctx.reply('Only the owner can manage admin permissions.');
      return showAdminPermissions(ctx, Number(data.slice('lib:permissions:'.length)));
    }
    if (data.startsWith('lib:permission:')) {
      const [, , targetValue, permission] = data.split(':');
      const targetId = Number(targetValue);
      const target = getUserById(targetId);
      if (
        user.id !== config.ownerId ||
        !target ||
        !AVAILABLE_PERMISSIONS.includes(permission as (typeof AVAILABLE_PERMISSIONS)[number])
      )
        return;
      const permissions = target.permissions.includes(permission)
        ? target.permissions.filter((item) => item !== permission)
        : [...target.permissions, permission];
      await updateUserPermissions(targetId, permissions, user.id);
      return showAdminPermissions(ctx, targetId);
    }
    if (data === 'lib:cancel') {
      textActionState.delete(user.id);
      return showHome(ctx);
    }

    if (data === 'admin:home') {
      return renderScreen(ctx, '🔧 Admin tools — choose a section:', getAdminKeyboard(user.id));
    }
    if (data === 'admin:requests' || data.startsWith('admin:requests:')) {
      const page = Number(data.split(':')[2] || 0);
      if (!hasPermission(user.id, 'manage_users')) {
        return ctx.reply('You do not have permission to manage access requests.');
      }
      return showPendingRequests(ctx, page);
    }
    if (data === 'admin:resources' || data.startsWith('admin:resources:')) {
      const page = Number(data.split(':')[2] || 0);
      if (
        !hasPermission(user.id, 'upload_resources') &&
        !hasPermission(user.id, 'delete_resources')
      ) {
        return ctx.reply('You do not have permission to manage resources.');
      }
      return showAdminResources(ctx, page);
    }
    if (data === 'admin:folders' || data.startsWith('admin:folders:')) {
      const page = Number(data.split(':')[2] || 0);
      if (!hasPermission(user.id, 'manage_folders'))
        return ctx.reply('You do not have permission to manage folders.');
      return showAdminFolders(ctx, page);
    }
    if (data === 'admin:recycle' || data.startsWith('admin:recycle:')) {
      const page = Number(data.split(':')[2] || 0);
      return showRecycleBin(ctx, page);
    }
    if (data === 'admin:audit' || data.startsWith('admin:audit:')) {
      const page = Number(data.split(':')[2] || 0);
      return showAuditLogs(ctx, page);
    }
    if (data === 'admin:users' || data.startsWith('admin:users:')) {
      const page = Number(data.split(':')[2] || 0);
      return showAdminUsers(ctx, page);
    }
    if (data === 'admin:usage' || data.startsWith('admin:usage:')) {
      const page = Number(data.split(':')[2] || 0);
      return showAssistantUsageOverview(ctx, page);
    }
    return next();
  });
}
