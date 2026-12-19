import type { AdminPermission } from './permissions';
import type { AssistantIntent } from './assistant/router';
import type { ConversationMessage } from './assistant/types';

type KnowledgeTopic =
  | 'overview'
  | 'commands'
  | 'usage'
  | 'account'
  | 'visibility'
  | 'browse'
  | 'naming'
  | 'downloads'
  | 'sessions'
  | 'assistant'
  | 'privacy'
  | 'admin'
  | 'upload'
  | 'delete'
  | 'folders'
  | 'users'
  | 'audit'
  | 'owner-actions'
  | 'operations'
  | 'health'
  | 'deployment'
  | 'provider';

interface KnowledgeEntry {
  topic: KnowledgeTopic;
  text: string;
}

const sharedAssistantKnowledge: KnowledgeEntry[] = [
  {
    topic: 'overview',
    text: 'MiniStore is a Telegram bot for browsing and managing files stored in private Telegram channels. There is no separate website.',
  },
  {
    topic: 'commands',
    text: 'Command reference: /start requests access or opens the store; /store opens the store menu; /search searches active resource titles, descriptions, and tags; /status shows the caller role and account status; /usage shows the caller assistant request usage and next reset; /help shows basic help; /cancel clears a pending prompt or upload session and cancels an assistant conversation; /ask asks this assistant. Users can edit an answered prompt to regenerate the assistant reply; editing an earlier prompt removes later dependent turns from the conversation. Only explain administrative features when the supplied caller role and permissions authorize them.',
  },
  {
    topic: 'usage',
    text: 'Assistant usage limits use a fixed 24-hour window that starts with the caller’s first request and resets the full quota when the window ends. Limits depend on the caller role supplied with the request. Every accepted request attempt counts, including a request whose provider call later fails. Usage data tracks request timestamps and the window start only; it does not contain prompts or answers. The assistant does not receive the caller remaining quota.',
  },
  {
    topic: 'account',
    text: 'People request access with /start. An approved active user can browse folders, search, favorite resources, and download current or earlier versions. Pending, rejected, suspended, and blocked accounts cannot use store features.',
  },
  {
    topic: 'visibility',
    text: 'Files and folders can be Public, Private, or Customize. Folder access is inherited from its parent when set to inherit, and child visibility can only narrow access allowed by ancestor folders. Private includes the owner and active admins; Customize includes the owner and selected active, approved accounts, with no admin bypass. Visibility changes apply immediately.',
  },
  {
    topic: 'browse',
    text: 'Browse from /store using inline buttons. Listings are paginated; a resource detail screen shows its metadata, versions, and download count. Search results match active resources by title, description, or tag.',
  },
  {
    topic: 'naming',
    text: 'Names are unique case-insensitively among active files and folders in the same folder. A collision is handled by adding a numbered suffix such as (1); file suffixes go before the extension. Names may be reused in different folders.',
  },
  {
    topic: 'downloads',
    text: 'Downloads are sent in Telegram. A download failure may mean the stored Telegram message is unavailable; ask an administrator to check the Storage Channel rather than repeatedly retrying.',
  },
  {
    topic: 'sessions',
    text: 'Use /cancel or the relevant Cancel button to stop a pending prompt or upload session. A bot restart clears temporary actions but does not remove saved resources or metadata.',
  },
  {
    topic: 'assistant',
    text: 'The assistant only explains MiniStore. It cannot perform actions, inspect live logs or health, see private channel history, or know an operation succeeded. For uncertain writes, check the store before retrying to avoid duplicate work.',
  },
  {
    topic: 'privacy',
    text: 'MiniStore does not record per-user search or browsing history. Download counts are aggregate and are not attributable to a particular person.',
  },
];

const adminAssistantKnowledge: KnowledgeEntry[] = [
  {
    topic: 'admin',
    text: 'The /admin command opens the administrator dashboard. Show and explain only actions allowed by the caller permissions listed in the supplied context. Admins cannot promote or demote administrators, change admin permissions, suspend or block users, or reactivate suspended or blocked accounts; those actions are reserved for the configured owner.',
  },
  {
    topic: 'owner-actions',
    text: 'Admins cannot promote or demote administrators, change admin permissions, suspend or block users, or reactivate suspended or blocked accounts; those actions are reserved for the configured owner.',
  },
  {
    topic: 'usage',
    text: 'Administrators may make 100 assistant requests per fixed 24-hour window starting with their first request; all 100 requests become available again when the window ends. The configured owner has no daily request limit.',
  },
];

const permissionKnowledge: Record<AdminPermission, KnowledgeEntry[]> = {
  upload_resources: [
    {
      topic: 'upload',
      text: 'With upload_resources, /upload starts a new upload to the root folder. An administrator can also upload new resources, add a version from a resource detail screen, and edit resource metadata.',
    },
    {
      topic: 'upload',
      text: 'Uploads support Telegram documents, photos, videos, audio, animations, voice notes, video notes, and stickers. Each upload is limited to 50 MB and Telegram may impose additional limits. Existing Telegram file IDs are rejected as duplicates.',
    },
    {
      topic: 'upload',
      text: 'Resource metadata limits: title 1–500 characters; description up to 4,000 characters; up to 20 tags of at most 100 characters each; category label up to 100 characters. Send - to clear description, tags, or category. Categories are labels, not a separate registry.',
    },
    {
      topic: 'visibility',
      text: 'With upload_resources, an administrator can change visibility for resources they can currently access. Any parent folder visibility still restricts the effective audience.',
    },
    {
      topic: 'upload',
      text: 'A version upload accepts one file per action. Previous versions remain downloadable unless an administrator with delete_resources moves an individual historical version to the recycle bin. The current version cannot be deleted independently.',
    },
    {
      topic: 'upload',
      text: 'If upload confirmation fails after a file was sent, check the resource list before retrying because Telegram may have accepted the media.',
    },
  ],
  delete_resources: [
    {
      topic: 'delete',
      text: 'With delete_resources, an administrator can move resources to the recycle bin, restore them, and permanently delete them. Permanent deletion cannot be undone and removes stored media and version records.',
    },
    {
      topic: 'delete',
      text: 'From a resource detail screen, an administrator with delete_resources can move an individual historical version to the recycle bin. From there, it can be restored or permanently deleted; the current version cannot be deleted independently.',
    },
    {
      topic: 'delete',
      text: 'Folder deletion, restoration, and permanent deletion also require manage_folders.',
    },
    {
      topic: 'delete',
      text: 'When restoring a folder, only entries deleted as part of that same folder deletion are restored. Items already in the recycle bin remain there. Restore a deleted parent folder before restoring an individual resource inside it. Name collisions on restore receive a numbered suffix.',
    },
    {
      topic: 'delete',
      text: 'If unsure whether an item is needed, restore it instead of permanently deleting it.',
    },
  ],
  manage_folders: [
    {
      topic: 'folders',
      text: 'With manage_folders, an administrator can create, rename, and move folders. Folder names are limited to 100 characters and nesting to 10 levels. A folder cannot be moved into itself or one of its descendants.',
    },
    {
      topic: 'visibility',
      text: 'With manage_folders, an administrator can change visibility for folders they can currently access or reset a folder to inherit visibility from its parent.',
    },
    {
      topic: 'naming',
      text: 'Folder names share the same case-insensitive naming space as files in their parent; collisions during create, rename, move, or restore receive a numbered suffix.',
    },
    {
      topic: 'folders',
      text: 'Folder delete, restore, and permanent-delete actions require both manage_folders and delete_resources.',
    },
  ],
  manage_users: [
    {
      topic: 'users',
      text: 'With manage_users, /users lists users and /requests opens pending access requests. An administrator can view users and requests and approve or reject requests. Users request access by sending /start; after approval they send /start again.',
    },
    {
      topic: 'users',
      text: 'A saved access decision may succeed even if its notification could not be delivered. Check the user or pending-request list before repeating a decision.',
    },
  ],
  view_audit_logs: [
    {
      topic: 'audit',
      text: 'With view_audit_logs, an administrator can view recent MiniStore audit activity from the admin tools. Selected resource, folder, and user-management operations are recorded.',
    },
    {
      topic: 'audit',
      text: 'The assistant receives only an aggregate count of recent audit events, not the audit records, actor names, identifiers, targets, or metadata.',
    },
  ],
};

const ownerAssistantKnowledge: KnowledgeEntry[] = [
  {
    topic: 'owner-actions',
    text: 'Only the configured owner can promote or demote administrators, change admin permissions, suspend or block users, and reactivate suspended or blocked accounts. The owner has all admin permissions.',
  },
  {
    topic: 'usage',
    text: 'The configured owner has no daily assistant request limit.',
  },
  {
    topic: 'operations',
    text: 'MiniStore stores metadata and audit records in PostgreSQL and media messages in the Storage Channel. Startup checks Storage Channel and PostgreSQL access and rebuilds the in-memory index from the database.',
  },
  {
    topic: 'health',
    text: 'A temporary health response of HTTP 503 can occur while startup recovery is running. Check service logs and allow the configured retry process to continue. Database or Storage Channel access failures can prevent normal operations.',
  },
  {
    topic: 'deployment',
    text: 'For Docker operations, use the Compose command documented for the deployment. Rebuild and recreate the container after application-code or dependency changes; changing only .env values requires recreating the container, not rebuilding the image.',
  },
  {
    topic: 'provider',
    text: 'The AI assistant provider URL, API key, model, and API format are configured in the environment. The URL, key, and model are required for MiniStore to start. The API key is used only as an HTTP authentication header and is not included in the assistant prompt. Never request, print, or share secret values.',
  },
  {
    topic: 'assistant',
    text: 'The assistant does not receive live runtime status, logs, channel permissions, environment values, source files, or deployment credentials. It can provide documented troubleshooting steps but cannot diagnose the current machine state.',
  },
];

const userAssistantKnowledge: KnowledgeEntry[] = [
  {
    topic: 'usage',
    text: 'Active regular users may make 50 assistant requests per fixed 24-hour window starting with their first request; all 50 requests become available again when the window ends.',
  },
];

const topicRules: Array<[KnowledgeTopic, RegExp]> = [
  ['overview', /\b(?:what is ministore|about ministore|separate website)\b/i],
  ['commands', /(?:\/\w+)|\bcommands?\b/i],
  [
    'usage',
    /\b(?:assistant usage|usage|quota|request limit|remaining requests|rate limit)\b|\breset\b[^.!?\n]{0,30}\b(?:quota|usage|requests?)\b/i,
  ],
  [
    'account',
    /\b(?:access request|request access|approval|approve|reject|pending accounts?|pending approval|active account|suspended|blocked|account status|sign up)\b/i,
  ],
  [
    'visibility',
    /\b(?:visibility|who can access|access permissions|inherit(?:ed|ance)?|customize(?: visibility)?|(?:public|private) (?:files?|folders?|resources?))\b/i,
  ],
  [
    'browse',
    /\b(?:browse|search|find|look for|resource|resources|file|files|document|documents|favorite|favorites|catalog)\b/i,
  ],
  ['naming', /\b(?:name collision|duplicate name|rename|numbered suffix|name(?:s|d)? reused)\b/i],
  ['downloads', /\b(?:download|downloads|version|storage channel|file id|media unavailable)\b/i],
  ['sessions', /\b(?:cancel|restart|pending prompt|temporary action|upload session)\b/i],
  [
    'assistant',
    /\b(?:what can you|can you|assistant (?:do|perform|access|see)|perform actions|live logs|private channel history|assistant capabilities)\b/i,
  ],
  ['privacy', /\b(?:privacy|search history|browsing history|download counts|per-user history)\b/i],
  ['admin', /\b(?:admin dashboard|\/admin|administrator tools|admin menu)\b/i],
  ['upload', /\b(?:upload|uploads|metadata limits|add a version|edit resource metadata)\b/i],
  [
    'delete',
    /\b(?:delete|deletion|recycle bin|restore|permanently|permanent deletion|historical version)\b/i,
  ],
  [
    'folders',
    /\b(?:create|rename|move|delete|restore|manage|nesting|hierarchy)\b[^.!?\n]{0,40}\bfolders?\b|\bfolder (?:visibility|names?|structure|nesting|hierarchy)\b/i,
  ],
  [
    'users',
    /\b(?:manage users|user list|users list|\/users|\/requests|access requests|pending requests|user-management|accounts? list|users?|accounts?|members?)\b/i,
  ],
  ['audit', /\b(?:audit|audit events|audit logs)\b/i],
  [
    'owner-actions',
    /\b(?:promote|demote|change admin permissions|suspend|block|reactivate|owner-only|owner permission)\b/i,
  ],
  [
    'operations',
    /\b(?:postgres(?:ql)?|database|storage channel|startup|index rebuild|recovery)\b/i,
  ],
  ['health', /\b(?:health|http 503|503 response|service logs)\b/i],
  ['deployment', /\b(?:docker|compose|deploy(?:ment)?|container|\.env)\b/i],
  [
    'provider',
    /\b(?:ai provider|provider url|api key|model configuration|api format|provider configuration)\b/i,
  ],
];

const allTopics = new Set(topicRules.map(([topic]) => topic));

function getRelevantTopics(question: string): Set<KnowledgeTopic> {
  const topics = new Set<KnowledgeTopic>();
  if (
    /\b(?:what can (?:i|we|you) do|what are all (?:the )?(?:features|capabilities)|full overview|how does ministore work)\b/i.test(
      question,
    )
  ) {
    return allTopics;
  }

  for (const [topic, pattern] of topicRules) {
    if (pattern.test(question)) topics.add(topic);
  }
  const asksToFindResources =
    /\b(?:browse|search|find|look for|catalog|favorite|favorites|do (?:we|you) have|is there|are there|list|show me)\b/i.test(
      question,
    );
  if (
    topics.has('browse') &&
    !asksToFindResources &&
    [...topics].some((topic) => topic !== 'browse')
  ) {
    topics.delete('browse');
  }
  return topics;
}

function isKnowledgeFollowUp(question: string): boolean {
  return /\b(?:it|its|that|those|these|them|this|same|more|again|also)\b/i.test(question);
}

function includesNonStatisticQuestion(question: string): boolean {
  return question.split(/[?!.;\n]+/).some((part) => {
    const clause = part.trim();
    if (
      !clause ||
      /\b(?:how many|how much|count|number of|total|statistics|stats|activity|summar(?:y|ize))\b/i.test(
        clause,
      )
    ) {
      return false;
    }
    return /\b(?:how|what|why|where|when|who|can|could|should|explain|help|tell me)\b/i.test(
      clause,
    );
  });
}

export function getAssistantKnowledge(
  role: string,
  permissions: string[],
  question: string,
  previousMessages: ConversationMessage[] = [],
  intent: AssistantIntent = 'help',
): string[] {
  if (
    (intent === 'statistics' && !includesNonStatisticQuestion(question)) ||
    intent === 'account' ||
    intent === 'unclear'
  ) {
    return [];
  }

  if (intent === 'resource_lookup' || intent === 'browse') return [];

  const lastUserQuestion = [...previousMessages]
    .reverse()
    .find((message) => message.role === 'user')?.content;
  const relevantQuestion =
    lastUserQuestion && isKnowledgeFollowUp(question)
      ? `${lastUserQuestion}\n${question}`
      : question;
  const relevantTopics = getRelevantTopics(relevantQuestion);
  const grantedPermissions = new Set(permissions);
  const entries = [
    ...sharedAssistantKnowledge,
    ...(role === 'user' ? userAssistantKnowledge : []),
    ...(role === 'admin' || role === 'owner' ? adminAssistantKnowledge : []),
    ...(role === 'owner' ? ownerAssistantKnowledge : []),
    ...Object.entries(permissionKnowledge).flatMap(([permission, guidance]) =>
      role === 'owner' || grantedPermissions.has(permission as AdminPermission) ? guidance : [],
    ),
  ];

  return entries.filter((entry) => relevantTopics.has(entry.topic)).map((entry) => entry.text);
}
