const MAX_ANSWER_LENGTH = 3_800;
const MAX_TELEGRAM_MESSAGE_LENGTH = 4_096;
const recognizedAssistantCommands = new Set([
  'start',
  'help',
  'ask',
  'usage',
  'store',
  'search',
  'upload',
  'cancel',
  'status',
  'admin',
  'users',
  'requests',
]);

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizeAssistantLinks(
  answer: string,
  supportBotUsername: string | null,
  preserveCode = true,
): string {
  const protectedCode: string[] = [];
  let marker = 'MINISTOREPROTECTEDCODE';
  while (answer.includes(marker)) marker += 'X';
  let sanitized = preserveCode
    ? answer.replace(/```[\s\S]*?```|`[^`\n]+`/g, (code) => {
        const placeholder = `${marker}${protectedCode.length}END`;
        protectedCode.push(code);
        return placeholder;
      })
    : answer;
  if (supportBotUsername) {
    const username = supportBotUsername.replace(/^@/, '');
    const supportLink = new RegExp(
      `\\[@${escapeRegExp(username)}\\]\\(https:\\/\\/t\\.me\\/${escapeRegExp(username)}\\)`,
      'gi',
    );
    sanitized = sanitized.replace(supportLink, `@${username}`);
  }
  sanitized = sanitized
    .replace(
      /\[([^\]\n]+)\]\((?:[a-z][a-z\d+.-]*:|\/\/|www\.)(?:[^\s()]+|\([^()\s]*\))*\)/gi,
      '$1 (external link omitted)',
    )
    .replace(
      /\b(?:[a-z][a-z\d+.-]*:\/\/|(?:mailto|tel|data|javascript|file):|www\.)[^\s<>()[\]{}]+|\/\/[^\s<>()[\]{}]+/gi,
      (url) => {
        const punctuation = url.match(/[.,!?;:]+$/)?.[0] ?? '';
        return `[external link omitted]${punctuation}`;
      },
    );
  const placeholderPattern = new RegExp(`${marker}(\\d+)END`, 'g');
  return sanitized.replace(placeholderPattern, (_match, index: string) => {
    return protectedCode[Number(index)] ?? '';
  });
}

function getSupportBotLinkEntities(
  answer: string,
  supportBotUsername: string | null,
): Array<{ type: 'text_link'; offset: number; length: number; url: string }> {
  if (!supportBotUsername) return [];
  const username = supportBotUsername.replace(/^@/, '');
  const mentionPattern = new RegExp(`(?<![\\w@])@${escapeRegExp(username)}(?![\\w])`, 'gi');
  const url = `https://t.me/${username}`;
  return [...answer.matchAll(mentionPattern)].map((match) => ({
    type: 'text_link',
    offset: match.index!,
    length: match[0].length,
    url,
  }));
}

export function formatAssistantResponse(
  answer: string,
  supportBotUsername: string | null = null,
): string {
  const protectedMarkup: string[] = [];
  let marker = 'MINISTORETOKEN';
  while (answer.includes(marker)) marker += 'X';
  const protect = (markup: string): string => {
    const placeholder = `${marker}${protectedMarkup.length}END`;
    protectedMarkup.push(markup);
    return placeholder;
  };

  let formatted = sanitizeAssistantLinks(answer, supportBotUsername)
    .replace(/```(?:[^\n`]*\n)?([\s\S]*?)```/g, (_match, code: string) =>
      protect(`<pre>${escapeHtml(code.replace(/\n$/, ''))}</pre>`),
    )
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, (_match, character: string) =>
      protect(escapeHtml(character)),
    );
  formatted = formatted.replace(/`([^`\n]+)`/g, (_match, code: string) =>
    protect(`<code>${escapeHtml(code)}</code>`),
  );

  formatted = formatted.replace(
    /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_match, label: string) => protect(escapeHtml(`${label} (external link omitted)`)),
  );

  if (supportBotUsername) {
    const username = supportBotUsername.replace(/^@/, '');
    const mentionPattern = new RegExp(`(?<![\\w@])@${escapeRegExp(username)}(?![\\w])`, 'gi');
    const supportLink = `<a href="https://t.me/${escapeHtml(username)}">${escapeHtml(`@${username}`)}</a>`;
    formatted = formatted.replace(mentionPattern, () => protect(supportLink));
  }

  const lines = formatted.split('\n');
  const tableFormatted: string[] = [];
  for (let line = 0; line < lines.length; line += 1) {
    const header = lines[line];
    const separator = lines[line + 1];
    if (
      header?.trim().startsWith('|') &&
      separator?.trim().startsWith('|') &&
      separator
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .every((cell) => /^:?-{3,}:?$/.test(cell.trim()))
    ) {
      const headers = splitMarkdownTableRow(header);
      const rows: string[] = [];
      line += 2;
      while (line < lines.length && lines[line].trim().startsWith('|')) {
        const cells = splitMarkdownTableRow(lines[line]);
        const row = headers
          .map((column, index) => {
            const value = cells[index]?.trim();
            return value ? `<b>${escapeHtml(column.trim())}:</b> ${formatTableCell(value)}` : '';
          })
          .filter(Boolean)
          .join(' · ');
        if (row) rows.push(row);
        line += 1;
      }
      line -= 1;
      tableFormatted.push(protect(rows.join('\n')));
      continue;
    }
    tableFormatted.push(header);
  }
  formatted = tableFormatted.join('\n');

  formatted = escapeHtml(formatted)
    .replace(/\*\*([\s\S]+?)\*\*|__([\s\S]+?)__/g, '<b>$1$2</b>')
    .replace(/~~(.+?)~~/g, '<s>$1</s>')
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)|(?<!_)_([^_\n]+)_(?!_)/g, '<i>$1$2</i>')
    .replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/^\s*\d+[.)]\s+/gm, '• ')
    .replace(/^\s*>\s?/gm, '▎ ')
    .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '────────');

  const placeholderPattern = new RegExp(`${marker}(\\d+)END`, 'g');
  let restored = formatted;
  for (let pass = 0; pass <= protectedMarkup.length; pass += 1) {
    restored = restored.replace(placeholderPattern, (_match, index: string) => {
      return protectedMarkup[Number(index)] ?? '';
    });
    if (!placeholderPattern.test(restored)) break;
    placeholderPattern.lastIndex = 0;
  }
  const commandPattern = /(^|[^\w/;&])\/([a-z0-9_]{1,32})(@[a-z0-9_]{5,32})?(?![\w])/gi;
  const formattedCode = restored.replace(/<code>([^<]*)<\/code>/gi, (_match, code: string) => {
    let result = '';
    let position = 0;
    for (const match of code.matchAll(commandPattern)) {
      if (!recognizedAssistantCommands.has(match[2]!.toLowerCase())) continue;
      const command = match[0].slice(match[1]!.length);
      const commandStart = match.index! + match[1]!.length;
      const commandEnd = commandStart + command.length;
      if (commandStart > position) {
        result += `<code>${code.slice(position, commandStart)}</code>`;
      }
      result += command;
      position = commandEnd;
    }
    if (position === 0) return `<code>${code}</code>`;
    if (position < code.length) result += `<code>${code.slice(position)}</code>`;
    return result;
  });
  return formattedCode
    .split(
      /(<pre\b[^>]*>[\s\S]*?<\/pre>|<code\b[^>]*>[\s\S]*?<\/code>|<a\b[^>]*>[\s\S]*?<\/a>|<[^>]+>)/gi,
    )
    .map((part) => {
      if (part.startsWith('<')) return part;
      return part.replace(commandPattern, (match, prefix: string, command: string) =>
        recognizedAssistantCommands.has(command.toLowerCase())
          ? match
          : `${prefix}<code>/${command}${match.slice(prefix.length + command.length + 1)}</code>`,
      );
    })
    .join('');
}

function splitMarkdownTableRow(row: string): string[] {
  return row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
}

function formatTableCell(value: string): string {
  return escapeHtml(value)
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, '<b>$1$2</b>')
    .replace(/~~(.+?)~~/g, '<s>$1</s>')
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)|(?<!_)_([^_\n]+)_(?!_)/g, '<i>$1$2</i>');
}

export function prepareAssistantReply(
  answer: string,
  cancelHint: string,
  forcePlainText = false,
  supportBotUsername: string | null = null,
): {
  text: string;
  parseMode?: 'HTML';
  entities?: Array<{ type: 'text_link'; offset: number; length: number; url: string }>;
} {
  const sourceAnswer = answer.slice(0, MAX_ANSWER_LENGTH);
  const plainAnswer = sanitizeAssistantLinks(sourceAnswer, supportBotUsername, false);
  const plainText = `${plainAnswer}\n\n${cancelHint}`;
  const entities = getSupportBotLinkEntities(plainAnswer, supportBotUsername);
  if (forcePlainText) return { text: plainText, ...(entities.length > 0 ? { entities } : {}) };

  const formatted = `${formatAssistantResponse(sourceAnswer, supportBotUsername)}\n\n${cancelHint}`;
  if (formatted.length > MAX_TELEGRAM_MESSAGE_LENGTH) {
    return { text: plainText, ...(entities.length > 0 ? { entities } : {}) };
  }
  return { text: formatted, parseMode: 'HTML' };
}
