import { Bot, Context } from 'grammy';
import { getSafeErrorMessage } from '../../errors';
import { approveUser, rejectUser } from '../../services/users';
import { notifyUserOfAccessDecision } from '../../services/notifications';
import { hasPermission } from '../../services/permissions';
import logger from '../../logger';
import { isAdminUser, getAdminKeyboard } from '../screens';
import { prepareForNavigation } from '../screens/shared';

export function registerAdminCallbacks(bot: Bot<Context>): void {
  bot.on('callback_query:data', async (ctx) => {
    const callbackData = ctx.callbackQuery.data;
    const user = ctx.from;
    await ctx.answerCallbackQuery();

    if (callbackData.startsWith('approve:') || callbackData.startsWith('reject:')) {
      if (!isAdminUser(user.id) || !hasPermission(user.id, 'manage_users')) {
        return ctx.reply('❌ You do not have permission to manage access requests.');
      }
      const [decision, ...returnTargetParts] = callbackData.split('|');
      const [decisionType, targetIdText, pageText] = decision.split(':');
      const approved = decisionType === 'approve';
      const telegramId = Number(targetIdText);
      if (!Number.isSafeInteger(telegramId) || telegramId <= 0) {
        return ctx.reply('Invalid access request.');
      }
      const requestedReturnTarget = returnTargetParts.join('|');
      const returnTarget = /^admin:(requests|users)(?::\d+)?$/.test(requestedReturnTarget)
        ? requestedReturnTarget
        : `admin:requests:${Number(pageText || 0)}`;
      await prepareForNavigation(ctx, user.id);

      let updated;
      try {
        updated = approved
          ? await approveUser(telegramId, user.id)
          : await rejectUser(telegramId, user.id);
      } catch (err) {
        logger.warn({ err, actorId: user.id, targetId: telegramId, msg: 'Access decision failed' });
        await ctx.reply(
          getSafeErrorMessage(err, 'Could not process this request. Please try again.'),
        );
        return;
      }

      const notified = await notifyUserOfAccessDecision(updated, approved);
      const decisionMessage =
        `${approved ? 'Approved' : 'Rejected'} access for ${updated.firstName || updated.username || telegramId}.` +
        (notified
          ? ' The user was notified.'
          : ' The decision was saved, but the user could not be notified.');
      try {
        await ctx.editMessageText(decisionMessage, {
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: returnTarget.startsWith('admin:requests')
                    ? 'View remaining requests'
                    : 'Back to users',
                  callback_data: returnTarget,
                },
              ],
            ],
          },
        });
      } catch (err) {
        logger.warn({
          err,
          actorId: user.id,
          targetId: telegramId,
          msg: 'Could not update access notification message',
        });
        await ctx.reply(decisionMessage);
      }
      return;
    }

    if (callbackData === 'admin:back') {
      if (!isAdminUser(user.id)) {
        return ctx.reply('❌ You do not have permission to use admin tools.');
      }
      await prepareForNavigation(ctx, user.id);
      return ctx.editMessageText('🔧 *Admin Dashboard*\n\nSelect an action below:', {
        parse_mode: 'Markdown',
        reply_markup: getAdminKeyboard(user.id),
      });
    }
  });
}
