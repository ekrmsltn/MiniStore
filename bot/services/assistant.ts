import { loadConfig } from '../config';
import { ForbiddenError, RateLimitError, ValidationError } from '../errors';
import { index } from '../telegram/index';
import { AssistantUsageEntity, type ResourceEntity } from '../models';
import { canAccessStore } from './users';
import { AVAILABLE_PERMISSIONS, hasPermission } from './permissions';
import { getAssistantKnowledge } from './assistant-knowledge';
import { getAssistantResourceContext } from './assistant/resources';
import { canAccessFolder, canAccessResource } from './visibility';
import {
  getAssistantIdentityContext,
  replaceUserIdentities,
  restoreUserIdentities,
  sanitizeAssistantText,
} from './assistant/identity';
import type { AssistantContext, ConversationMessage } from './assistant/types';
import {
  assistantIntentPrompt,
  getAssistantStatisticsFollowUpQuestion,
  parseAssistantIntent,
  routeAssistantIntentWithRules,
  type AssistantIntent,
} from './assistant/router';
import {
  formatAssistantResponse as formatAssistantText,
  prepareAssistantReply as prepareAssistantText,
} from './assistant/formatting';
import { extractAnswer, getEndpoint, getSystemPrompt } from './assistant/provider';

const config = loadConfig();

export function formatAssistantResponse(answer: string): string {
  return formatAssistantText(answer, config.ownerSupportBotUsername);
}

export function prepareAssistantReply(
  answer: string,
  cancelHint: string,
  forcePlainText = false,
): ReturnType<typeof prepareAssistantText> {
  return prepareAssistantText(answer, cancelHint, forcePlainText, config.ownerSupportBotUsername);
}

const MAX_QUESTION_LENGTH = 1_500;
const MAX_ANSWER_LENGTH = 3_800;
const MAX_PROVIDER_RESPONSE_BYTES = 1_048_576;
const REQUEST_TIMEOUT_MS = 30_000;
const USER_COOLDOWN_MS = 10_000;
const ASSISTANT_USAGE_WINDOW_MS = 24 * 60 * 60 * 1_000;
const CONVERSATION_TTL_MS = 30 * 60 * 1_000;
const MAX_CONVERSATION_MESSAGES = 10;
const recentRequests = new Map<number, number>();
const requestLocks = new Map<number, Promise<void>>();
interface ConversationState {
  messages: ConversationMessage[];
  updatedAt: number;
  startIndex: number;
  authorizationFingerprint?: string;
  lastIntent?: AssistantIntent;
}
const conversations = new Map<number, ConversationState>();
const inFlightRequests = new Map<number, AbortController>();
export class AssistantProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssistantProviderError';
  }
}

export class AssistantCancelledError extends Error {
  constructor() {
    super('The assistant request was cancelled');
    this.name = 'AssistantCancelledError';
  }
}

async function requestProvider(
  content: string,
  prompt: string,
  maxTokens: number,
  controller: AbortController,
): Promise<string> {
  const isAnthropic = config.aiApiFormat === 'anthropic';
  const safeContent = sanitizeAssistantText(content);
  const safePrompt = sanitizeAssistantText(prompt);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(isAnthropic
      ? { 'x-api-key': config.apiKey!, 'anthropic-version': '2023-06-01' }
      : { authorization: `Bearer ${config.apiKey}` }),
  };
  const body = isAnthropic
    ? {
        model: config.aiModel,
        max_tokens: maxTokens,
        system: safePrompt,
        messages: [{ role: 'user', content: safeContent }],
      }
    : {
        model: config.aiModel,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: safePrompt },
          { role: 'user', content: safeContent },
        ],
      };

  let response: Response;
  try {
    response = await fetch(getEndpoint(config.aiBaseUrl!, config.aiApiFormat), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
  } catch {
    if (controller.signal.aborted) throw new AssistantCancelledError();
    throw new AssistantProviderError(
      'The AI service could not be reached. Please try again later.',
    );
  }

  if (controller.signal.aborted) throw new AssistantCancelledError();
  if (!response.ok) {
    throw new AssistantProviderError(
      `The AI service returned HTTP ${response.status}. Please try again later.`,
    );
  }

  let payload: unknown;
  try {
    payload = await readProviderPayload(response);
  } catch (error) {
    if (controller.signal.aborted) throw new AssistantCancelledError();
    if (error instanceof AssistantProviderError) throw error;
    throw new AssistantProviderError('The AI service returned an invalid response.');
  }

  const answer = extractAnswer(payload, config.aiApiFormat);
  if (!answer) throw new AssistantProviderError('The AI service returned no answer.');
  if (controller.signal.aborted) throw new AssistantCancelledError();
  return answer;
}

async function readProviderPayload(response: Response): Promise<unknown> {
  const contentLength = response.headers.get('content-length');
  if (
    contentLength !== null &&
    /^\d+$/.test(contentLength.trim()) &&
    Number(contentLength) > MAX_PROVIDER_RESPONSE_BYTES
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw new AssistantProviderError('The AI service returned a response that was too large.');
  }

  if (!response.body) throw new Error('The provider response had no body');

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_PROVIDER_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new AssistantProviderError('The AI service returned a response that was too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
}

export interface AssistantUsageStatus {
  role: 'owner' | 'admin' | 'user';
  used: number;
  limit: number | null;
  remaining: number | null;
  resetsAt: Date | null;
}

export interface AssistantReply {
  answer: string;
  conversationAnswer: string;
  resourceIds: string[];
}

export interface AssistantUsageOverview {
  totalUsers: number;
  activeUsers: number;
  activeAdmins: number;
  pendingUsers: number;
  suspendedUsers: number;
  blockedUsers: number;
  entries: Array<{
    name: string;
    role: string;
    status: string;
    usage: AssistantUsageStatus | null;
  }>;
}

function getUsageSnapshot(
  telegramId: number,
  role: 'owner' | 'admin' | 'user',
): AssistantUsageStatus {
  if (role === 'owner') {
    return { role, used: 0, limit: null, remaining: null, resetsAt: null };
  }

  const now = Date.now();
  const { requestTimestamps, windowStartedAt } = getActiveUsageWindow(
    index.getAssistantUsage(telegramId),
    now,
  );
  const limit = role === 'admin' ? 100 : 50;

  return {
    role,
    used: requestTimestamps.length,
    limit,
    remaining: Math.max(0, limit - requestTimestamps.length),
    resetsAt:
      requestTimestamps.length > 0 && windowStartedAt !== null
        ? new Date(windowStartedAt + ASSISTANT_USAGE_WINDOW_MS)
        : null,
  };
}

function getActiveUsageWindow(
  usage: AssistantUsageEntity | undefined,
  now: number,
): { requestTimestamps: string[]; windowStartedAt: number | null } {
  if (!usage) return { requestTimestamps: [], windowStartedAt: null };

  const requestTimestamps = usage.requestTimestamps
    .map((timestamp) => ({ timestamp, time: Date.parse(timestamp) }))
    .filter(({ time }) => Number.isFinite(time) && time <= now)
    .sort((left, right) => left.time - right.time);
  const storedStart = usage.windowStartedAt ? Date.parse(usage.windowStartedAt) : Number.NaN;
  const windowStartedAt =
    Number.isFinite(storedStart) && storedStart <= now
      ? storedStart
      : (requestTimestamps[0]?.time ?? null);

  if (windowStartedAt === null || now >= windowStartedAt + ASSISTANT_USAGE_WINDOW_MS) {
    return { requestTimestamps: [], windowStartedAt: null };
  }

  return {
    requestTimestamps: requestTimestamps
      .filter(({ time }) => time >= windowStartedAt)
      .map(({ timestamp }) => timestamp),
    windowStartedAt,
  };
}

interface ResolvedAssistantContext {
  context: AssistantContext;
  activeResources: ResourceEntity[];
}

export function getAssistantUsageStatus(telegramId: number): AssistantUsageStatus {
  if (!canAccessStore(telegramId)) {
    throw new ForbiddenError('You need an active MiniStore account to view assistant usage');
  }

  const role =
    String(telegramId) === String(config.ownerId)
      ? 'owner'
      : index.getUserByTelegramId(telegramId)?.role === 'admin'
        ? 'admin'
        : 'user';
  return getUsageSnapshot(telegramId, role);
}

export function getAssistantUsageOverview(ownerId: number): AssistantUsageOverview {
  if (ownerId !== config.ownerId) {
    throw new ForbiddenError('Only the configured owner can view all-user assistant usage');
  }

  const users = index
    .getUsers()
    .filter((user) => user.telegramId !== config.ownerId)
    .sort((left, right) => {
      const byRole = left.role.localeCompare(right.role);
      if (byRole !== 0) return byRole;
      const byStatus = left.status.localeCompare(right.status);
      if (byStatus !== 0) return byStatus;
      return (left.firstName || left.username || '').localeCompare(
        right.firstName || right.username || '',
      );
    });

  return {
    totalUsers: users.length,
    activeUsers: users.filter((user) => user.role === 'user' && user.status === 'active').length,
    activeAdmins: users.filter((user) => user.role === 'admin' && user.status === 'active').length,
    pendingUsers: users.filter((user) => user.role === 'pending').length,
    suspendedUsers: users.filter((user) => user.status === 'suspended').length,
    blockedUsers: users.filter((user) => user.status === 'blocked').length,
    entries: users.map((user) => {
      const role = user.role === 'admin' ? 'admin' : user.role === 'user' ? 'user' : null;
      return {
        name:
          [user.firstName, user.lastName].filter(Boolean).join(' ') ||
          user.username ||
          String(user.telegramId),
        role: user.role,
        status: user.status,
        usage: role ? getUsageSnapshot(user.telegramId, role) : null,
      };
    }),
  };
}

function asksAboutStatus(question: string, status: string, subjects: string): boolean {
  const modifier = '(?:(?:currently|still|now)\\s+)?';
  const linkingVerb = '(?:(?:are|is|were|was|have been)\\s+)?';
  return new RegExp(
    `\\b(?:${modifier}${status}(?:\\s+(?:currently|still|now))?\\s+${subjects}|${subjects}\\s+(?:(?:that|who)\\s+)?${linkingVerb}${modifier}${status})\\b`,
    'i',
  ).test(question);
}

function asksAboutSharedUserAdminStatus(question: string, status: string): boolean {
  const modifier = '(?:(?:currently|still|now)\\s+)?';
  const linkingVerb = '(?:(?:are|is|were|was|have been)\\s+)?';
  const userTerms = '(?:users?|accounts?|members?)';
  const adminTerms = '(?:admins?|administrators?)';
  const sharedSubjects = `(?:${userTerms}\\s+and\\s+${adminTerms}|${adminTerms}\\s+and\\s+${userTerms})`;
  return new RegExp(
    `\\b(?:${modifier}${status}\\s+${sharedSubjects}|${sharedSubjects}\\s+(?:(?:that|who)\\s+)?${linkingVerb}${modifier}${status})\\b`,
    'i',
  ).test(question);
}

function hasResourceLabel(resource: ResourceEntity, label: 'guide' | 'manual'): boolean {
  const labelPattern = new RegExp(`(?:^|[^a-z0-9])${label}s?(?=$|[^a-z0-9])`, 'i');
  return [
    resource.title,
    resource.fileName ?? '',
    resource.categoryId ?? '',
    ...resource.tags,
  ].some((value) => labelPattern.test(value));
}

function getAssistantActivity(
  question: string,
  permissions: string[],
  activeResources: ResourceEntity[],
  activeFolders: ReturnType<typeof index.getFolders>,
  intent: AssistantIntent,
): Record<string, number> {
  if (intent !== 'statistics') return {};

  const broadStatistics =
    /\b(?:overall\s+(?:(?:store\s+)?(?:stats|statistics|activity|summary))|store\s+(?:stats|statistics|activity)|activity\s+summary)\b/i.test(
      question,
    );
  const activity: Record<string, number> = {};
  const asksAboutResources = /\b(?:resources?|files?|documents?|library|catalog)\b/i.test(question);
  const asksAboutGuides = /\bguides?\b/i.test(question);
  const asksAboutManuals = /\bmanuals?\b/i.test(question);
  const asksAboutFolders = /\bfolders?\b/i.test(question);
  const asksAboutDownloads = /\bdownloads?\b/i.test(question);
  const userAccountTerms = '(?:users?|accounts?|members?)';
  const adminTerms = '(?:admins?|administrators?)';
  const userStatuses = ['active', 'inactive', 'pending', 'blocked', 'suspended'];
  const hasUserStatus = userStatuses.some(
    (status) =>
      asksAboutStatus(question, status, userAccountTerms) ||
      asksAboutSharedUserAdminStatus(question, status),
  );
  const hasAdminStatus = userStatuses.some(
    (status) =>
      asksAboutStatus(question, status, adminTerms) ||
      asksAboutSharedUserAdminStatus(question, status),
  );
  const asksAboutPendingRequests =
    /\b(?:(?:currently|still|now)\s+)?(?:pending|access)\s+requests?\b|\brequests?\s+(?:(?:are|is|were|was)\s+)?(?:(?:currently|still|now)\s+)?pending\b/i.test(
      question,
    );
  const asksAboutUsers =
    /\b(?:users?|accounts?|members?|admins?|administrators?)\b/i.test(question) ||
    asksAboutPendingRequests;
  const userTerms = '(?:users?|members?)';
  const accountTerms = 'accounts?';
  const asksAboutActiveUsers =
    asksAboutStatus(question, 'active', userTerms) ||
    asksAboutSharedUserAdminStatus(question, 'active');
  const asksAboutActiveAccounts = asksAboutStatus(question, 'active', accountTerms);
  const asksAboutInactiveAccounts = asksAboutStatus(question, 'inactive', accountTerms);
  const asksAboutActiveAdmins =
    asksAboutStatus(question, 'active', adminTerms) ||
    asksAboutSharedUserAdminStatus(question, 'active');
  const asksAboutInactiveAdmins =
    asksAboutStatus(question, 'inactive', adminTerms) ||
    asksAboutSharedUserAdminStatus(question, 'inactive');
  const asksAboutTotalUsers =
    new RegExp(`\\b${userAccountTerms}\\b`, 'i').test(question) && !hasUserStatus;
  const asksAboutTotalAdmins =
    new RegExp(`\\b${adminTerms}\\b`, 'i').test(question) && !hasAdminStatus;
  const asksAboutInactiveUsers =
    asksAboutStatus(question, 'inactive', userTerms) ||
    asksAboutSharedUserAdminStatus(question, 'inactive');
  const asksAboutPendingUsers = asksAboutStatus(question, 'pending', userAccountTerms);
  const asksAboutBlockedUsers = asksAboutStatus(question, 'blocked', userAccountTerms);
  const asksAboutSuspendedUsers = asksAboutStatus(question, 'suspended', userAccountTerms);
  const asksAboutAudit = /\baudit\b/i.test(question);

  if (broadStatistics || asksAboutResources) {
    activity.activeResources = activeResources.length;
  }
  if (asksAboutGuides) {
    activity.guides = activeResources.filter((resource) =>
      hasResourceLabel(resource, 'guide'),
    ).length;
  }
  if (asksAboutManuals) {
    activity.manuals = activeResources.filter((resource) =>
      hasResourceLabel(resource, 'manual'),
    ).length;
  }
  if (broadStatistics || asksAboutFolders) activity.activeFolders = activeFolders.length;
  if (broadStatistics || asksAboutDownloads) {
    activity.totalDownloads = activeResources.reduce(
      (total, resource) => total + resource.downloadCount,
      0,
    );
  }
  if (
    (broadStatistics || asksAboutUsers) &&
    (permissions.includes('all') || permissions.includes('manage_users'))
  ) {
    const users = index.getUsers().filter((entry) => entry.telegramId !== config.ownerId);
    if (asksAboutTotalUsers) activity.totalUsers = users.length;
    if (asksAboutActiveAccounts) {
      activity.activeAccounts = users.filter((entry) => entry.status === 'active').length;
    }
    if (asksAboutInactiveAccounts) {
      activity.inactiveAccounts = users.filter((entry) => entry.status === 'inactive').length;
    }
    if (asksAboutTotalAdmins) {
      activity.totalAdmins = users.filter((entry) => entry.role === 'admin').length;
    }
    if (broadStatistics || asksAboutActiveUsers) {
      activity.activeUsers = users.filter(
        (entry) => entry.role === 'user' && entry.status === 'active',
      ).length;
    }
    if (broadStatistics || asksAboutActiveAdmins) {
      activity.activeAdmins = users.filter(
        (entry) => entry.role === 'admin' && entry.status === 'active',
      ).length;
    }
    if (asksAboutInactiveAdmins) {
      activity.inactiveAdmins = users.filter(
        (entry) => entry.role === 'admin' && entry.status === 'inactive',
      ).length;
    }
    if (broadStatistics || asksAboutPendingRequests) {
      activity.pendingRequests = users.filter((entry) => entry.role === 'pending').length;
    }
    if (asksAboutInactiveUsers) {
      activity.inactiveUsers = users.filter(
        (entry) => entry.role === 'user' && entry.status === 'inactive',
      ).length;
    }
    if (asksAboutPendingUsers) {
      activity.pendingUsers = users.filter((entry) => entry.role === 'pending').length;
    }
    if (asksAboutBlockedUsers) {
      activity.blockedUsers = users.filter((entry) => entry.status === 'blocked').length;
    }
    if (asksAboutSuspendedUsers) {
      activity.suspendedUsers = users.filter((entry) => entry.status === 'suspended').length;
    }
  }
  if (
    (broadStatistics || asksAboutAudit) &&
    (permissions.includes('all') || permissions.includes('view_audit_logs'))
  ) {
    activity.auditEventsLast30Days = index
      .getAudits()
      .filter(
        (entry) => Date.now() - Date.parse(entry.timestamp) <= 30 * 24 * 60 * 60 * 1000,
      ).length;
  }

  return activity;
}

function getAssistantClarification(question: string, previousIntent?: AssistantIntent): string {
  const asksForResourceSummary =
    /\b(?:summary|summari[sz]e)\b/i.test(question) &&
    (/\b(?:resources?|files?|documents?|guides?|manuals?|library|catalog)\b/i.test(question) ||
      previousIntent === 'resource_lookup' ||
      previousIntent === 'browse');
  if (asksForResourceSummary) {
    return 'I can’t read file contents to summarize them, but I can help you find or download the file.';
  }

  const asksForCount = /\b(?:how many|how much|count|number of|total)\b/i.test(question);
  const asksForPendingAdminCount =
    asksForCount &&
    /\b(?:(?:currently|still|now)\s+)?pending\s+(?:admins?|administrators?)\b|\b(?:admins?|administrators?)\s+(?:(?:are|is|were|was)\s+)?(?:(?:currently|still|now)\s+)?pending\b/i.test(
      question,
    );
  if (asksForPendingAdminCount) {
    return 'Pending accounts have the pending role rather than the admin role, so MiniStore cannot provide a pending-admin count.';
  }

  const asksForUnavailableAdminStatusCount =
    asksForCount &&
    /\b(?:admins?|administrators?)\b/i.test(question) &&
    /\b(?:blocked|suspended)\b/i.test(question);
  if (asksForUnavailableAdminStatusCount) {
    return 'I cannot determine from current account records whether blocked or suspended accounts were admins, so I cannot give an exact count.';
  }

  const asksForNegatedStatusCount =
    asksForCount &&
    /\b(?:users?|accounts?|members?|admins?|administrators?)\b/i.test(question) &&
    /\b(?:not|no longer|aren't|isn't|wasn't|weren't|haven't|hasn't)(?:\s+been)?\s+(?:(?:currently|still|now)\s+)?(?:active|inactive|pending|blocked|suspended)\b/i.test(
      question,
    );
  if (asksForNegatedStatusCount) {
    return 'I can’t treat “not active” as one account status because MiniStore tracks inactive, blocked, suspended, and pending accounts separately. Which status do you mean?';
  }

  const asksForUnspecifiedRequestCount =
    /\b(?:how many|how much|count|number of|total)\b[^.!?\n]{0,60}\brequests?\b/i.test(question) &&
    !/\b(?:pending|access)\s+requests?\b/i.test(question);
  if (asksForUnspecifiedRequestCount) {
    return 'I can count pending access requests. Did you mean those, or another type of request?';
  }

  return 'I’m not sure what you mean. Are you asking how to use MiniStore, looking for a specific file, or asking about a count or account?';
}

function getAssistantContext(
  telegramId: number,
  question = '',
  intent: AssistantIntent = 'unclear',
  intentTarget: AssistantIntent = intent,
): ResolvedAssistantContext {
  if (!canAccessStore(telegramId)) {
    cancelAssistantConversation(telegramId);
    throw new ForbiddenError('You need an active MiniStore account to use the assistant');
  }

  const isOwner = String(telegramId) === String(config.ownerId);
  const user = index.getUserByTelegramId(telegramId);
  const role = isOwner ? 'owner' : user?.role || 'user';
  const permissions = isOwner
    ? ['all']
    : AVAILABLE_PERMISSIONS.filter((permission) => hasPermission(telegramId, permission));

  const activeResources = index
    .getResources()
    .filter((resource) => !resource.isDeleted && canAccessResource(telegramId, resource));
  const activeFolders = index
    .getFolders()
    .filter((folder) => !folder.isDeleted && canAccessFolder(telegramId, folder.id));
  const activity = getAssistantActivity(
    question,
    permissions,
    activeResources,
    activeFolders,
    intentTarget,
  );

  return {
    context: {
      role,
      permissions,
      intent,
      intentTarget,
      knowledge: [],
      activity,
    },
    activeResources,
  };
}

function getAssistantAccessFingerprint(
  telegramId: number,
  context: Pick<AssistantContext, 'role' | 'permissions'>,
): string {
  const resources = index
    .getResources()
    .filter((resource) => !resource.isDeleted && canAccessResource(telegramId, resource))
    .map((resource) => resource.id)
    .sort();
  const folders = index
    .getFolders()
    .filter((folder) => !folder.isDeleted && canAccessFolder(telegramId, folder.id))
    .map((folder) => folder.id)
    .sort();
  return JSON.stringify({
    role: context.role,
    permissions: [...context.permissions].sort(),
    resources,
    folders,
  });
}

function sanitizeAssistantAnswer(
  answer: string,
  currentResources: AssistantContext['currentResources'],
  currentUsers: AssistantContext['currentUsers'],
): AssistantReply {
  const allowedIds = new Map(
    (currentResources?.items ?? []).map((resource) => [
      resource.resourceId.toLowerCase(),
      resource.resourceId,
    ]),
  );
  const resourceIds: string[] = [];
  const allowedUserReferences = new Map(
    (currentUsers?.items ?? []).map((profile) => [
      profile.reference.toUpperCase(),
      profile.reference.toUpperCase(),
    ]),
  );
  const selectedIds = new Set<string>();
  const answerWithoutMarkers = answer.replace(
    /\[\[MINISTORE_DOWNLOADS:([^\]]*)\]\]/gi,
    (_marker, ids: string) => {
      for (const candidate of ids.split(',')) {
        const resourceId = allowedIds.get(candidate.trim().toLowerCase());
        if (resourceId && !selectedIds.has(resourceId)) {
          selectedIds.add(resourceId);
          resourceIds.push(resourceId);
        }
      }
      return '';
    },
  );
  const sanitizedAnswer = answerWithoutMarkers
    .replace(/^.*\bresource:[a-z0-9_-]+\b.*$/gim, '')
    .replace(/^\s*(?:[-*•]\s*)?(?:resource\s*)?ids?\s*[:-].*$/gim, '')
    .replace(/^\s*(?:[-*•]\s*)?tags?\s*(?::|-|includes?\b).*$/gim, '')
    .replace(/\[\[MINISTORE_USER:[^\]]*(?:\]\]?|$)|\bUSER_[A-Z0-9_]+\b/gi, (marker) => {
      const reference = marker.startsWith('[[')
        ? marker.match(/^\[\[MINISTORE_USER:(USER_[A-F0-9]{12})\]\]$/i)?.[1]
        : marker;
      const allowedReference = reference && allowedUserReferences.get(reference.toUpperCase());
      return allowedReference ? `[[MINISTORE_USER:${allowedReference}]]` : '';
    })
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const safeAnswer =
    sanitizedAnswer ||
    (resourceIds.length > 0
      ? 'I found a matching resource. Use the Download button below.'
      : currentResources
        ? 'I could not find a matching active resource.'
        : 'I could not prepare a safe answer. Please rephrase your question.');
  if (resourceIds.length === 0 && sanitizedAnswer) {
    for (const resource of currentResources?.items ?? []) {
      if (sanitizedAnswer.toLowerCase().includes(resource.title.toLowerCase())) {
        resourceIds.push(resource.resourceId);
      }
    }
  }

  return {
    answer: safeAnswer,
    conversationAnswer: safeAnswer,
    resourceIds,
  };
}

async function reserveAssistantRequest(telegramId: number, role: string): Promise<void> {
  const previous = requestLocks.get(telegramId);
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  requestLocks.set(telegramId, current);
  await previous;

  try {
    const now = Date.now();
    if (role !== 'owner') {
      const previousRequest = recentRequests.get(telegramId);
      if (previousRequest !== undefined && now - previousRequest < USER_COOLDOWN_MS) {
        throw new ValidationError('Please wait a few seconds before asking the assistant again');
      }

      for (const [userId, requestedAt] of recentRequests) {
        if (now - requestedAt >= USER_COOLDOWN_MS) recentRequests.delete(userId);
      }

      const existing = index.getAssistantUsage(telegramId);
      const limit = role === 'admin' ? 100 : 50;
      const activeWindow = getActiveUsageWindow(existing, now);
      const requestTimestamps = activeWindow.requestTimestamps;
      const windowStartedAt = activeWindow.windowStartedAt ?? now;
      if (requestTimestamps.length >= limit) {
        const nextAvailableAt = windowStartedAt + ASSISTANT_USAGE_WINDOW_MS;
        throw new RateLimitError(
          `You've reached your limit of ${limit} assistant requests in 24 hours. Your next request will be available at ${new Date(nextAvailableAt).toISOString()} (UTC).`,
        );
      }

      const timestamp = new Date(now).toISOString();
      const updated: AssistantUsageEntity = {
        type: 'assistant_usage',
        id: `assistant_usage:${telegramId}`,
        telegramId,
        requestTimestamps: [...requestTimestamps, timestamp],
        windowStartedAt: new Date(windowStartedAt).toISOString(),
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
      };
      if (existing) {
        await index.updateEntity(updated);
      } else {
        await index.saveEntity(updated);
      }
      recentRequests.set(telegramId, now);
    }
  } finally {
    release();
    if (requestLocks.get(telegramId) === current) requestLocks.delete(telegramId);
  }
}

function getConversationState(telegramId: number): ConversationState {
  const now = Date.now();
  for (const [userId, conversation] of conversations) {
    if (now - conversation.updatedAt >= CONVERSATION_TTL_MS) conversations.delete(userId);
  }
  return conversations.get(telegramId) ?? { messages: [], updatedAt: now, startIndex: 0 };
}

function getConversation(telegramId: number): ConversationMessage[] {
  return getConversationState(telegramId).messages;
}

export function cancelAssistantConversation(telegramId: number): void {
  inFlightRequests.get(telegramId)?.abort();
  inFlightRequests.delete(telegramId);
  conversations.delete(telegramId);
  recentRequests.delete(telegramId);
}

export function isAssistantConfigured(): boolean {
  return Boolean(config.aiBaseUrl && config.apiKey && config.aiModel);
}

export function getAssistantConversationLength(telegramId: number): number {
  const conversation = getConversationState(telegramId);
  return conversation.startIndex + conversation.messages.length;
}

export async function askAssistantWithResources(
  telegramId: number,
  question: string,
  options: { conversationPrefixLength?: number } = {},
): Promise<AssistantReply> {
  if (!isAssistantConfigured() || !config.aiBaseUrl || !config.apiKey || !config.aiModel) {
    throw new ValidationError(
      'The MiniStore assistant has not been configured by the administrator',
    );
  }
  if (typeof question !== 'string' || !question.trim() || question.length > MAX_QUESTION_LENGTH) {
    throw new ValidationError(`Ask a question of 1–${MAX_QUESTION_LENGTH} characters`);
  }

  const initialContext = getAssistantContext(telegramId).context;
  await reserveAssistantRequest(telegramId, initialContext.role);
  const initialResolvedContext = getAssistantContext(telegramId, question);
  const authorizationFingerprint = getAssistantAccessFingerprint(
    telegramId,
    initialResolvedContext.context,
  );
  let conversation = getConversationState(telegramId);
  if (conversation.authorizationFingerprint !== authorizationFingerprint) {
    conversations.delete(telegramId);
    conversation = { messages: [], updatedAt: Date.now(), startIndex: 0 };
  }
  conversation.authorizationFingerprint = authorizationFingerprint;
  if (options.conversationPrefixLength !== undefined) {
    const absolutePrefixLength = Math.max(
      0,
      Math.min(
        options.conversationPrefixLength,
        conversation.startIndex + conversation.messages.length,
      ),
    );
    const relativePrefixLength = Math.max(0, absolutePrefixLength - conversation.startIndex);
    conversation = {
      messages: conversation.messages.slice(0, relativePrefixLength),
      updatedAt: Date.now(),
      startIndex: Math.min(absolutePrefixLength, conversation.startIndex),
      authorizationFingerprint,
      lastIntent: undefined,
    };
    conversations.set(telegramId, conversation);
  }
  const preliminaryIdentityContext = getAssistantIdentityContext(
    telegramId,
    question,
    getConversation(telegramId),
    false,
  );
  const previousMessages = preliminaryIdentityContext.previousMessages;
  const controller = new AbortController();
  inFlightRequests.get(telegramId)?.abort();
  inFlightRequests.set(telegramId, controller);

  try {
    const routedIntent = routeAssistantIntentWithRules(
      question,
      previousMessages,
      conversation.lastIntent,
      initialResolvedContext.activeResources,
    ) ??
      parseAssistantIntent(
        await requestProvider(
          JSON.stringify({
            question: preliminaryIdentityContext.question.replace(/\[PRIVATE_USER\]/g, 'a user'),
            recentConversation: previousMessages
              .filter((message) => message.role === 'user')
              .slice(-1),
            previousIntent: conversation.lastIntent ?? null,
          }),
          assistantIntentPrompt,
          120,
          controller,
        ),
      ) ?? { intent: 'unclear', searchTerms: [], confidence: 0 };
    if (controller.signal.aborted) throw new AssistantCancelledError();

    const refreshedContext = getAssistantContext(telegramId).context;
    const currentAuthorizationFingerprint = getAssistantAccessFingerprint(
      telegramId,
      refreshedContext,
    );
    if (currentAuthorizationFingerprint !== authorizationFingerprint) {
      throw new AssistantProviderError(
        'Your role, permissions, or resource access changed while I was preparing this answer. Please ask again.',
      );
    }

    const intentTarget =
      routedIntent.intent === 'follow_up'
        ? (conversation.lastIntent ?? 'unclear')
        : routedIntent.intent;
    const isResourceFollowUp =
      routedIntent.intent === 'follow_up' &&
      (intentTarget === 'resource_lookup' || intentTarget === 'browse');
    const statisticsFollowUpQuestion =
      routedIntent.intent === 'follow_up' && intentTarget === 'statistics'
        ? getAssistantStatisticsFollowUpQuestion(
            question,
            previousMessages,
            conversation.lastIntent,
          )
        : undefined;
    const resolvedContext = getAssistantContext(
      telegramId,
      statisticsFollowUpQuestion ?? question,
      routedIntent.intent,
      intentTarget,
    );
    const identityContext =
      intentTarget === 'account'
        ? getAssistantIdentityContext(telegramId, question, getConversation(telegramId))
        : preliminaryIdentityContext;
    const context = resolvedContext.context;
    const activeResources = resolvedContext.activeResources;
    context.knowledge = getAssistantKnowledge(
      context.role,
      context.permissions,
      question,
      previousMessages,
      intentTarget,
    );
    context.currentUsers = identityContext.context;
    context.currentResources = getAssistantResourceContext(
      question,
      previousMessages,
      activeResources,
      intentTarget,
      routedIntent.searchTerms,
      isResourceFollowUp,
    );
    const contextAndQuestion = [
      'Verified caller role, permissions, routed intent, credential-free MiniStore knowledge, and permitted aggregate facts (JSON):',
      JSON.stringify(context),
      'Recent conversation (JSON; use only for this conversation and follow the current verified role and permissions):',
      JSON.stringify(previousMessages),
      'User question:',
      identityContext.question.trim(),
    ].join('\n');
    const answer =
      routedIntent.intent === 'unclear'
        ? getAssistantClarification(question, conversation.lastIntent)
        : await requestProvider(
            contextAndQuestion,
            getSystemPrompt(config.ownerSupportBotUsername),
            800,
            controller,
          );

    if (controller.signal.aborted) throw new AssistantCancelledError();
    const currentContext = getAssistantContext(telegramId).context;
    const finalAuthorizationFingerprint = getAssistantAccessFingerprint(telegramId, currentContext);
    if (finalAuthorizationFingerprint !== authorizationFingerprint) {
      throw new AssistantProviderError(
        'Your role, permissions, or resource access changed while I was preparing this answer. Please ask again.',
      );
    }

    const sanitizedAnswer = sanitizeAssistantText(answer);
    const identitySafeAnswer = context.currentUsers
      ? replaceUserIdentities(
          sanitizedAnswer,
          identityContext.profiles,
          new Set(context.currentUsers.items.map((profile) => profile.reference)),
        ).replace(/\[PRIVATE_USER\]/g, 'a user')
      : sanitizedAnswer;
    const reply = sanitizeAssistantAnswer(
      identitySafeAnswer,
      context.currentResources,
      context.currentUsers,
    );
    const conversationAnswer = reply.conversationAnswer.slice(0, MAX_ANSWER_LENGTH);
    const unboundedMessages: ConversationMessage[] = [
      ...previousMessages,
      { role: 'user' as const, content: identityContext.question.trim() },
      { role: 'assistant' as const, content: conversationAnswer },
    ];
    const messages = unboundedMessages.slice(-MAX_CONVERSATION_MESSAGES);
    conversations.set(telegramId, {
      messages,
      updatedAt: Date.now(),
      startIndex: conversation.startIndex + unboundedMessages.length - messages.length,
      authorizationFingerprint,
      lastIntent: intentTarget,
    });
    const limitedAnswer = reply.answer.slice(0, MAX_ANSWER_LENGTH);
    return {
      ...reply,
      answer: restoreUserIdentities(limitedAnswer, identityContext.profilesByReference),
      conversationAnswer,
    };
  } finally {
    if (inFlightRequests.get(telegramId) === controller) {
      inFlightRequests.delete(telegramId);
    }
  }
}

export async function askAssistant(telegramId: number, question: string): Promise<string> {
  return (await askAssistantWithResources(telegramId, question)).answer;
}
