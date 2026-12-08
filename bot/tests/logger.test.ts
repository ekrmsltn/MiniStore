import { afterEach, describe, expect, it } from 'vitest';
import { redactLogLine, serializeErrorForLog } from '../logger';

describe('error logging', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('redacts bot tokens embedded in Telegram API URLs', () => {
    const error = new Error(
      'Request to https://api.telegram.org/bot123456:secret-token/sendMessage failed',
    );

    const serialized = JSON.stringify(serializeErrorForLog(error));

    expect(serialized).toContain('https://api.telegram.org/bot[REDACTED]');
    expect(serialized).not.toContain('123456:secret-token');
  });

  it('redacts tokens in nested error causes', () => {
    const cause = new Error(
      'Request to https://api.telegram.org/bot123456:secret-token/sendMessage failed',
    );
    const error = new Error('Telegram request failed', { cause });

    const serialized = JSON.stringify(serializeErrorForLog(error));

    expect(serialized).toContain('https://api.telegram.org/bot[REDACTED]');
    expect(serialized).not.toContain('123456:secret-token');
  });

  it('redacts configured secrets, credential fields, and identifier fields from full log lines', () => {
    process.env.API_HASH = 'private-api-hash-value';
    process.env.TELEGRAM_USER_SESSION = 'private-owner-session-value';
    process.env.API_KEY = 'private-ai-api-key-value';
    process.env.DATABASE_URL =
      'postgresql://ministore:private-database-password@db.example/ministore';
    process.env.OWNER_ID = '123456789';

    const line = JSON.stringify({
      msg: 'Request failed using private-api-hash-value and owner 123456789',
      err: { message: 'Session private-owner-session-value failed' },
      requestHeaders: { authorization: 'Bearer private-ai-api-key-value' },
      botToken: 'top-secret-token',
      databaseUrl: process.env.DATABASE_URL,
      databaseError: `Connection failed: ${process.env.DATABASE_URL}`,
      userId: 123456789,
      channel_id: '-1001234567890',
      updateType: 'message',
    });

    const redacted = redactLogLine(`${line}\n`);

    expect(redacted).not.toContain('private-api-hash-value');
    expect(redacted).not.toContain('private-owner-session-value');
    expect(redacted).not.toContain('private-ai-api-key-value');
    expect(redacted).not.toContain('top-secret-token');
    expect(redacted).not.toContain('private-database-password');
    expect(redacted).not.toContain('db.example');
    expect(redacted).not.toContain('123456789');
    expect(redacted).not.toContain('-1001234567890');
    expect(redacted).toContain('"userId":"[ID]"');
    expect(redacted).toContain('"channel_id":"[ID]"');
    expect(redacted).toContain('"updateType":"message"');
    expect(redacted.endsWith('\n')).toBe(true);
  });

  it('redacts webhook secrets in request headers', () => {
    process.env.WEBHOOK_SECRET = 'private-webhook-secret-value';
    const line = JSON.stringify({
      headers: { 'x-telegram-bot-api-secret-token': 'private-webhook-secret-value' },
    });

    expect(redactLogLine(line)).not.toContain('private-webhook-secret-value');
  });

  it('redacts authorization credentials and IDs embedded in free-form error messages', () => {
    const line = JSON.stringify({
      err: {
        message:
          'Authorization: Bearer eyJhbGciOi.test.signature; telegramId=987654321; peer_id=-1001234567890; API_ID=123',
      },
      details: {
        authorization: 'Bearer another-sensitive-value',
        refreshToken: 'another-refresh-token',
      },
    });

    const redacted = redactLogLine(line);

    expect(redacted).not.toContain('eyJhbGciOi.test.signature');
    expect(redacted).not.toContain('987654321');
    expect(redacted).not.toContain('-1001234567890');
    expect(redacted).not.toContain('API_ID=123');
    expect(redacted).not.toContain('another-sensitive-value');
    expect(redacted).not.toContain('another-refresh-token');
    expect(redacted).toContain('telegramId=[ID]');
  });

  it('redacts credential parameters embedded in log messages', () => {
    const redacted = redactLogLine(
      JSON.stringify({
        msg: 'Request failed?access_token=secret-value&next=ok api_key=other-secret',
      }),
    );

    expect(redacted).not.toContain('secret-value');
    expect(redacted).not.toContain('other-secret');
    expect(redacted).toContain('access_token=[REDACTED]');
    expect(redacted).toContain('api_key=[REDACTED]');
  });

  it('redacts credentials from URLs, authorization headers, and camel-case fields', () => {
    const redacted = redactLogLine(
      JSON.stringify({
        message:
          'http://api.telegram.org/bot123456:bot-secret/sendMessage https://alice:password@api.example.test/v1?apiKey=provider-secret&key=other-secret Authorization: Basic user:password; accessKey=private-access-key; jwt=eyJhbGciOi.test.signature',
        headers: { authorization: 'Basic user:password' },
        botToken: '123456:bot-secret',
        apiHash: 'private-api-hash',
        authKey: 'private-auth-key',
      }),
    );

    expect(redacted).not.toContain('bot-secret');
    expect(redacted).not.toContain('alice:password');
    expect(redacted).not.toContain('provider-secret');
    expect(redacted).not.toContain('other-secret');
    expect(redacted).not.toContain('user:password');
    expect(redacted).not.toContain('private-access-key');
    expect(redacted).not.toContain('private-api-hash');
    expect(redacted).not.toContain('private-auth-key');
    expect(redacted).not.toContain('eyJhbGciOi.test.signature');
  });

  it('redacts short configured secrets without replacing them inside unrelated words', () => {
    process.env.API_KEY = 'a+b';
    const redacted = redactLogLine(
      JSON.stringify({ message: 'Credential a+b failed; unrelated word cab remains.' }),
    );

    expect(redacted).not.toContain('a+b');
    expect(redacted).toContain('cab');
  });
});
