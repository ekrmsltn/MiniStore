import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnv, setupEnv } from './helpers';

describe('command help text', () => {
  beforeEach(() => setupEnv());

  afterAll(() => resetEnv());

  it('documents status and cancellation commands for everyone', async () => {
    const { formatHelpMessage } = await import('../handlers/commands');
    const help = formatHelpMessage(false);

    expect(help).toContain('/status — Check your account status');
    expect(help).toContain('/cancel — Cancel an assistant question or pending action');
    expect(help).not.toContain('/admin');
  });

  it('lists admin commands separately for admins', async () => {
    const { formatHelpMessage } = await import('../handlers/commands');
    const help = formatHelpMessage(true);

    expect(help).toContain('Admin commands:');
    expect(help).toContain('/admin — Open admin tools');
    expect(help).toContain('/users — Manage users (user-management permission)');
    expect(help).toContain('/requests — Review access requests (user-management permission)');
    expect(help).toContain(
      '/upload — Upload a file to MiniStore (requires upload_resources permission)',
    );
    expect(help).not.toContain('/upload — Upload a file to MiniStore (admins)');
  });

  it('clears unsaved visibility selections with /cancel', async () => {
    vi.resetModules();
    const clearVisibilityDraft = vi.fn(() => true);
    vi.doMock('../handlers/state', async () => ({
      ...(await vi.importActual('../handlers/state')),
      clearCustomVisibilitySelectionsForUser: clearVisibilityDraft,
    }));
    const commandHandlers = new Map<string, (ctx: never) => Promise<unknown>>();
    const bot = {
      command: (name: string, handler: (ctx: never) => Promise<unknown>) =>
        commandHandlers.set(name, handler),
      callbackQuery: vi.fn(),
      on: vi.fn(),
    };
    const { registerCommandHandlers } = await import('../handlers/commands');
    registerCommandHandlers(bot as never);
    const ctx = { from: { id: 12345 }, reply: vi.fn() };

    await commandHandlers.get('cancel')!(ctx as never);

    expect(clearVisibilityDraft).toHaveBeenCalledWith(12345);
    expect(ctx.reply).toHaveBeenCalledWith('✅ Pending action cancelled.');
    vi.doUnmock('../handlers/state');
  });
});
