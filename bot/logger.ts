/**
 * Centralized logging using Pino.
 * Provides structured JSON logs with request context.
 */

import pino from 'pino';

const telegramBotApiUrl = /https?:\/\/api\.telegram\.org\/bot[^/\s"'`]+/gi;
const bearerCredential = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const credentialParameter =
  /((?:^|[?&\s"'`{,])(?:[\w-]*(?:token|secret|password|session|credential|authorization|cookie|api.?hash)|[\w-]*(?:api|auth|private|access|client|signing|encryption|webhook)[_-]?(?:key|hash|secret)|key)\s*[=:])[^\s&"'`},;]+/gi;
const urlCredentials = /(https?:\/\/)[^/\s:@]+(?::[^/\s@]*)?@/gi;
const authorizationHeader =
  /\b((?:proxy-)?authorization\s*[:=]\s*)(?:(?:Bearer|Basic|Token)\s+)?[^\s,;"']+(?:\s+[^\s,;"']+)?/gi;
const telegramBotToken = /\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g;
const commonApiToken =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{30,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;
const jwtCredential = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const privateKey = /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gi;
const contextualTelegramId =
  /\b((?:telegram\s+)?(?:user|chat|channel|owner|actor|target|message|file|account|peer|telegram|api)(?:[_\s-]?id))\s*[:=#]?\s*(-?\d{3,})\b/gi;

const REDACTED = '[REDACTED]';
const REDACTED_ID = '[ID]';

function getConfiguredValues(pattern: RegExp): string[] {
  return Object.entries(process.env)
    .filter(([key, value]) => {
      pattern.lastIndex = 0;
      return pattern.test(key) && Boolean(value);
    })
    .map(([, value]) => value!);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function redactString(value: string, includeIdentifiers = true): string {
  let redacted = value
    .replace(telegramBotApiUrl, 'https://api.telegram.org/bot[REDACTED]')
    .replace(urlCredentials, '$1[REDACTED]@')
    .replace(authorizationHeader, '$1[REDACTED]');
  redacted = redacted
    .replace(bearerCredential, 'Bearer [REDACTED]')
    .replace(credentialParameter, '$1[REDACTED]')
    .replace(telegramBotToken, REDACTED)
    .replace(commonApiToken, REDACTED)
    .replace(jwtCredential, REDACTED)
    .replace(privateKey, REDACTED)
    .replace(contextualTelegramId, '$1=[ID]');
  const sensitiveValues = [
    ...getConfiguredValues(
      /TOKEN|SECRET|PASSWORD|SESSION|DATABASE[_-]?URL|CONNECTION[_-]?STRING|API[_-]?(?:HASH|KEY|SECRET)|AUTH[_-]?KEY|CREDENTIAL|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|JWT|(?:^|_)KEY(?:_|$)/i,
    ),
    ...(includeIdentifiers
      ? getConfiguredValues(/(?:^|_)(?:API_ID|OWNER_ID|STORAGE_CHANNEL_ID|MANAGEMENT_CHANNEL_ID)$/i)
      : []),
  ].sort((a, b) => b.length - a.length);

  for (const sensitiveValue of sensitiveValues) {
    if (sensitiveValue.length >= 5) {
      redacted = redacted.split(sensitiveValue).join(REDACTED);
    } else {
      const exactValue = new RegExp(
        `(^|[^A-Za-z0-9])${escapeRegExp(sensitiveValue)}(?=$|[^A-Za-z0-9])`,
        'g',
      );
      redacted = redacted.replace(exactValue, `$1${REDACTED}`);
    }
  }
  return redacted;
}

export function redactSensitiveText(value: string): string {
  return redactString(value, false);
}

function isIdentifierKey(key: string): boolean {
  return key === 'id' || /(?:_id|Id)s?$/i.test(key);
}

function redactValue(value: unknown, key?: string): unknown {
  if (
    key &&
    /token|secret|password|session|api.?hash|api.?key|api.?id|authorization|cookie|credential|private.?key|passphrase|auth.?key|client.?secret|access.?key|signing.?key|encryption.?key|database.?url|connection.?string|jwt|key$/i.test(
      key,
    )
  ) {
    return REDACTED;
  }
  if (key && isIdentifierKey(key)) return REDACTED_ID;
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([childKey, childValue]) => [
        childKey,
        redactValue(childValue, childKey),
      ]),
    );
  }
  return value;
}

export function redactLogLine(line: string): string {
  const newline = line.endsWith('\n') ? '\n' : '';
  const serialized = line.slice(0, line.length - newline.length);
  return `${JSON.stringify(redactValue(JSON.parse(serialized)))}${newline}`;
}

export function serializeErrorForLog(error: Error): unknown {
  return redactValue(pino.stdSerializers.errWithCause(error));
}

const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  serializers: { err: serializeErrorForLog },
  hooks: { streamWrite: redactLogLine },
  transport:
    process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'test'
      ? undefined
      : {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:standard',
          },
        },
  base: {
    hostname: 'ministore',
  },
});

export default logger;
