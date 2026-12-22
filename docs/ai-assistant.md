# MiniStore AI Assistant

This guide explains how the assistant works, what it can access, how it handles
resource questions, and how to configure and maintain it. For general Telegram
commands and permissions, see the [bot guide](./bot-guide.md). For deployment
and environment-variable setup, see the [operations guide](./operations.md).

## What the assistant does

The assistant provides conversational help about MiniStore using a maintained,
credential-free knowledge base and the caller's verified role and permissions.
It can answer user workflow questions, provide permission-appropriate
administrative guidance, use current resource details to find files, and share
resources with an in-chat **Download** button.

The assistant is read-only. It has no tools to change users, permissions,
files, folders, or settings. It is not a general search of the source code,
documentation, logs, Telegram channels, or live server. It must not guess when
its supplied knowledge does not answer a question.

## Who can use it

The configured owner and active, approved accounts with the `user` or `admin`
role can use the assistant. Pending, rejected, suspended, blocked, and inactive
accounts cannot. The bot checks access before sending a request to the
provider.

The caller role and permission set come from MiniStore's current account data,
not claims in a question:

- **Owner:** receives owner-level help.
- **Admin:** receives guidance only for permissions currently granted to that
  admin.
- **User:** receives user workflows and is directed to an administrator for
  restricted tasks.

The assistant does not disclose owner-only workflows to regular users or
admins without the necessary permissions. A direct question about the
configured owner's identity may be answered with the owner's saved display
name and validated public Telegram username, if available. The bot refreshes
this saved profile when the owner sends `/start`. Actual profile values are
added locally to the final reply rather than sent to the AI provider. For
non-owner callers, the provider receives only a pseudonymous reference for
this lookup, not the owner's role, status, permissions, or creation date.
Callers can also ask who they are or what name is saved for their own account.
The model writes the answer using a pseudonymous `current_caller` reference;
the bot resolves it locally. Questions about the assistant itself are answered
as the MiniStore help assistant.

To let the assistant direct users to human support, configure
`OWNER_SUPPORT_BOT_USERNAME` with the public username of the separate
MiniStore-Owner bot (with or without a leading `@`). When set, the assistant
receives its `@username` and `https://t.me/username` link and can share it when
a user asks to contact the owner or needs human help. This links to the support
bot, not directly to an individual staff account. Requesters can start a
private chat and send a text request; it is queued for authorized staff, who
reply in that support-bot chat. The assistant should refer users there for a
human review, an account-specific decision, or a question the approved
MiniStore knowledge cannot answer. It must not claim staff are online or
promise a response time. If unset, no support-bot contact is provided to the
AI; the assistant must not invent one. The username is public contact
information, not a bot token or other credential.

For owner-only questions about user accounts, the bot can match an exact
stored display name or public username locally. It masks matched names,
usernames, and Telegram IDs before sending the question to the AI. The AI sees
only pseudonymous references and selected account facts: role,
status, granted admin permissions, and creation date. Each reference is labeled
as the current caller, configured owner, or another account, without sending
the identity itself. Broad account questions
include at most 30 profile references per request. When answering the owner,
the bot replaces each account reference in the final Telegram reply with the
stored display name and public username, but never a Telegram ID. The owner
can therefore see the real saved identity and the available account facts;
masking applies only to provider requests and stored assistant conversation
history. Those real identity values are not included in the provider request
or saved in assistant conversation history; only pseudonymous references and
non-identifying answer text are retained in the short-lived conversation.
Before saving a model response, the bot masks any known profile names,
usernames, or Telegram IDs it echoes.
References use a random process-local key and cease to be stable when the bot
restarts. The AI determines the response structure and which requested account
facts to include. Locally, the bot only substitutes pseudonymous references
using the exact `[[MINISTORE_USER:USER_0123456789AB]]` marker with the saved
display name and clickable public username; unrecognized or malformed markers
are removed. This local parser does not generate a fixed profile block, so
count-only questions stay focused. Username links open the corresponding
`t.me` profile.

Use the **🤖 Ask assistant** button in `/store`, `/ask` to enter a question,
or `/ask <question>` to ask directly. After an answer, send another plain-text
message to continue the conversation. Use `/cancel` to stop an in-flight
request and clear the conversation. You can also edit one of your prompts that
the assistant has answered: the bot generates a replacement answer and edits
its previous reply. If you edit an earlier prompt, later turns based on the old
version are removed from the conversation. `/usage` shows your current request
usage.

## Resource search and delivery

For an explicit catalog request or a clear follow-up to one, the bot reads the current active resource
catalog that the current caller is authorized to access and ranks those
records locally using terms from the question against titles, tags, filenames,
descriptions, categories, file types, and folder paths. Matching is lexical;
it is not vector search. Procedural questions about how to browse or search do
not attach catalog records. Deleted resources and resources hidden by a folder
or resource visibility rule are excluded, including from requested resource
and download counts. Active folder counts are also limited to folders the
caller can access. The catalog is refreshed for each catalog request. At most
eight matches are sent to the model. Broad catalog questions use the eight
most recently updated accessible records and send only their titles (plus
internal IDs needed for validated Download buttons); if the catalog is larger,
the assistant says the list is partial and directs users to `/store` for the
full paginated catalog. Use `/search` for focused searches.

The assistant never receives resource metadata or counts for files the caller
cannot access. A change to the caller's accessible resource or folder set
clears that caller's prior assistant turns before the next provider request.
Access is checked again before the assistant response is saved or returned,
and again when a Download button is used.

Resource metadata helps the assistant match the request; it should not be
dumped as a metadata list in the answer. The assistant should name relevant
resources naturally and may include a folder path when it helps the user
locate or browse to the file. It may mention a relevant tag or search term
when useful for finding the file, but should not list tags by default. It must
not reveal MiniStore resource IDs or Telegram storage details. The model can
select resources using an internal marker; the bot removes the marker and
validates every selected ID against the current active catalog before using
it. If the model does not provide a marker but names a current resource, the
bot can use that active title as a fallback selection.

For a validated match, the bot shows a **Download** button labelled with the
resource title. Tapping the button makes the bot copy the file from the private
Storage Channel into the user's Telegram chat. The assistant does not create
or provide a public download URL. If the resource has been deleted or is no
longer available when the button is used, normal store handling reports that
the file is unavailable.

For focused resource searches, the AI provider may receive the selected
records' MiniStore IDs, title, description, tags, filename, file type and size,
category, folder, version, download count, and timestamps to support matching.
Broad catalog requests send only titles and internal IDs. The provider does not receive
Telegram storage message IDs, Telegram file IDs, or uploader IDs. Do not put
sensitive information in resource metadata: selected metadata is sent to the
configured provider for resource questions.

## Information sent to the AI provider

MiniStore sends requests to the provider configured by the operator. Depending
on the question and the caller's permissions, a request can contain:

- The user's question and up to five recent question/answer pairs.
- For an ambiguous request only, a separate intent-classification call gets
  the identity-masked question, the most recent prior user question, and the
  prior intent label. It receives no assistant answers, role, permission,
  account, or catalog records and returns only a constrained intent, optional
  resource search terms, and confidence. This extra provider call is part of
  the same assistant request and does not use a second quota slot; the current
  question may therefore be sent twice.
- The caller's verified role and explicitly granted permissions.
- Credential-free, question-relevant knowledge entries selected after applying
  the caller's role and permissions. Broad capability questions may include
  broader guidance.
- Aggregate metrics only when explicitly requested. Resource and folder counts
  are limited to what the caller can access; user and pending-request counts
  require `manage_users`, and recent audit-event counts require
  `view_audit_logs`.
- For relevant questions, up to eight matching current resource records as
  described above.
- For owner-only account questions, pseudonymous references and selected
  account facts, as described above. A direct owner-identity question uses the
  same local resolution and does not send the owner's name or username.

The model prompt does not contain provider credentials, `.env` contents,
Telegram IDs, private user profile names or usernames, raw audit records, or
other users' individual activity, Telegram channel history, or source files.
The configured public support-bot username is the intentional exception and
is included only as the human-support contact link. For owner-only account
lookups, the prompt contains pseudonymous references and selected account
facts, never actual profile identity values. Current assistant usage counts
are not included in the prompt. Known configured secrets and credential-shaped
text are redacted before provider requests, and Telegram `@handles` in
questions or conversation text are masked except for the configured public
support-bot handle. The provider API key is used only for request
authentication; it is not included in model message content.

Clear questions are routed locally. A low-confidence or malformed classifier
result is treated as unclear, so the assistant receives no catalog, account,
or aggregate context and is instructed to ask one brief clarification. The
bot asks a fixed, concise clarification without making a second provider call.
The classifier cannot grant access: MiniStore independently scopes all
retrieved data using the caller's current account and permissions.

Questions and the listed context leave the MiniStore process and are subject
to the configured provider's data handling, retention, and privacy policies.
Do not include passwords, API keys, tokens, private personal data, or other
sensitive information in questions or resource metadata. Operators should
review the provider's policies and inform users that the assistant is enabled.

## Conversation memory and privacy

Conversation state is process-memory-only and contains at most five recent
question/answer pairs. It expires after 30 minutes without a follow-up, is
cleared by `/cancel`, and is lost when the bot restarts. MiniStore does not
write assistant transcripts to disk, application logs, or the Management
Channel. Follow-up turns are sent to the provider as part of the next request.

Telegram does not notify the bot when a user manually clears chat history, so
clearing the Telegram chat does not clear this short-lived server-side
conversation. Send `/cancel` to clear it immediately.

Assistant usage is tracked separately from conversation content. Accepted
request attempts count toward the quota even if the provider later fails.
Usage timestamps are persisted as `assistant_usage` records in PostgreSQL so
limits survive restarts; prompts and answers are not stored in those records.
Only the configured owner can view the all-account AI usage overview.

## Request limits and reliability

- Maximum question length: 1,500 characters.
- Per-user cooldown: 10 seconds between requests for admins and regular users.
- Fixed 24-hour quota window starting with the user's first request: 50
  requests for users, 100 for admins, unlimited for the configured owner. The
  full quota resets when that window ends.
- Provider request timeout: 30 seconds.
- Maximum provider response body: 1 MiB; larger responses are rejected while
  reading the response.
- Provider completion limit: 800 tokens; the returned answer is limited to
  3,800 characters before Telegram formatting.

The `/usage` command and assistant reply footer show usage and the quota reset
time. Limit errors include the reset time in UTC.

Provider, validation, access, and rate-limit errors are handled with safe
user-facing messages. Provider response bodies are not logged or shown to the
user. Unexpected failures are logged and mapped to a generic temporary error.
A provider outage makes assistant requests unavailable but does not stop
ordinary store operations.

## Answer formatting

The bot renders common Markdown such as headings, emphasis, lists, tables, and
code in Telegram. It escapes provider-supplied HTML instead of interpreting it,
and only formats links with `http` or `https` URLs. Telegram bot commands are
kept tappable even when written anywhere inside inline code; ordinary code
remains formatted. Commands inside fenced code blocks remain code. If formatted
output is too long or Telegram rejects its formatting, the bot falls back to
bounded plain text.

## Provider configuration

MiniStore requires all three values below to start:

```dotenv
AI_BASE_URL=https://api.example.com/v1
API_KEY=replace_with_your_provider_key
AI_MODEL=replace_with_a_model_identifier
```

`AI_API_FORMAT` is optional and defaults to `openai-compatible`. Set it to
`anthropic` for a provider's native Anthropic Messages API. The base URL must
use HTTPS in production; localhost endpoints are allowed for development. The
application appends `/chat/completions` for the OpenAI-compatible format or
`/messages` for Anthropic.

Keep `API_KEY` in the environment. It is sent only in the provider's
authentication header, not in prompts, application logs, or user-facing
errors. Never commit or share the key. See the [operations guide](./operations.md)
for configuration, deployment, and secret-management instructions.

## Implementation and maintenance

Request orchestration and the public API are in
`bot/services/assistant.ts`. Focused assistant modules under
`bot/services/assistant/` handle provider prompts and parsing, identity masking
and restoration, Telegram-safe formatting, shared context types, and resource
context ranking. Telegram interaction and validated resource download buttons
are in `bot/handlers/assistant-ui.ts`. The maintained product reference and
role-gated knowledge are in `bot/services/assistant-knowledge.ts`.

When changing assistant behavior:

1. Keep role and permission checks in MiniStore code; never trust a role
   claimed in a prompt.
2. Keep context minimal, caller-scoped, bounded, and fresh. Review every new
   field for privacy before sending it to the provider.
3. Treat prompts and resource metadata as untrusted data. Do not add provider
   tools or unrestricted access to source code, documentation, logs, or
   channel history.
4. Validate model-selected resource IDs against the current active catalog.
   Never display internal IDs or raw metadata markers in replies or saved
   conversation turns.
5. Keep provider credentials and response bodies out of prompts and logs.
   Preserve request timeouts, input/output limits, cancellation, and safe
   error handling.
6. Test authorization boundaries, prompt contents, resource matching and
   selection validation, deleted-resource handling, answer sanitization,
   conversation expiry/cancellation, quota behavior, and provider failures.

See the [developer guide](./development.md#required-ai-assistant) for the
engineering contract and test expectations.
