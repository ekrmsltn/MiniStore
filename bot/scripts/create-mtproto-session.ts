import { randomUUID } from 'node:crypto';
import { chmod, rename, unlink, writeFile } from 'node:fs/promises';
import { emitKeypressEvents, type Interface, type Key } from 'node:readline';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { resolve } from 'node:path';
import { TelegramClient } from 'teleproto';
import { StringSession } from 'teleproto/sessions';
import { loadConfig } from '../config';

let pipedInput: Interface | undefined;

function askWithoutEcho(prompt: string): Promise<string> {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    pipedInput ??= createInterface({ input: stdin, output: stdout, terminal: false });
    return pipedInput.question(prompt);
  }

  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdin.resume();
  stdout.write(prompt);

  return new Promise((resolveAnswer, rejectAnswer) => {
    let answer = '';

    const cleanup = () => {
      stdin.off('keypress', onKeypress);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
    };

    const onKeypress = (character: string, key: Key) => {
      if (key.ctrl && (key.name === 'c' || key.name === 'd')) {
        cleanup();
        rejectAnswer(new Error('Authentication cancelled'));
      } else if (key.name === 'return' || key.name === 'enter') {
        cleanup();
        resolveAnswer(answer);
      } else if (key.name === 'backspace') {
        answer = [...answer].slice(0, -1).join('');
      } else if (character && !key.ctrl && !key.meta) {
        answer += character;
      }
    };

    stdin.on('keypress', onKeypress);
  });
}

async function saveSession(session: string): Promise<void> {
  const sessionPath = resolve(__dirname, '../../.telegram-user-session');
  const temporaryPath = `${sessionPath}.${randomUUID()}.tmp`;

  try {
    await writeFile(temporaryPath, `${session}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await chmod(temporaryPath, 0o600);
    await rename(temporaryPath, sessionPath);
  } catch (error) {
    try {
      await unlink(temporaryPath);
    } catch (cleanupError) {
      if (!(
        cleanupError instanceof Error &&
        'code' in cleanupError &&
        cleanupError.code === 'ENOENT'
      )) {
        throw new AggregateError(
          [error, cleanupError],
          'Could not clean up temporary session file',
        );
      }
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const config = loadConfig({
    requireTelegramUserSession: false,
    requireWebhook: false,
    requireAI: false,
    requireDatabase: false,
  });
  const apiId = Number(config.apiId);
  if (!Number.isSafeInteger(apiId) || apiId <= 0) {
    throw new Error('API_ID must be a positive safe integer');
  }

  const client = new TelegramClient(new StringSession(''), apiId, config.apiHash, {
    connectionRetries: 5,
    requestRetries: 3,
  });

  try {
    await client.start({
      phoneNumber: () => askWithoutEcho('Telegram phone number: '),
      phoneCode: () => askWithoutEcho('Telegram login code: '),
      password: () => askWithoutEcho('Telegram 2FA password (if enabled): '),
      onError: (error) => {
        throw error;
      },
    });

    const user = await client.getMe();
    if (String(user.id) !== String(config.ownerId)) {
      throw new Error('The authenticated Telegram account does not match OWNER_ID');
    }

    await saveSession(client.session.save());
    stdout.write(
      '\nOwner session saved to .telegram-user-session with owner-only permissions. Copy it into TELEGRAM_USER_SESSION using a secure editor or your deployment secret settings.\n',
    );
  } finally {
    await client.disconnect();
    pipedInput?.close();
  }
}

main().catch(() => {
  console.error(
    'Could not create MTProto session. Check Telegram connectivity and account configuration; error details are omitted to protect credentials.',
  );
  process.exitCode = 1;
});
