import { describe, expect, it } from 'vitest';
import { createMockResource } from './helpers';
import { parseAssistantIntent, routeAssistantIntentWithRules } from '../services/assistant/router';

describe('assistant intent router', () => {
  const resources = [createMockResource({ id: 'resource:python-guide', title: 'Python Guide' })];

  it.each([
    ['How do I search for a file?', 'help'],
    ['How do I list all files?', 'help'],
    ['Do we have a way to export data?', 'help'],
    ['How many files can I access?', 'statistics'],
    ['How many guides are available?', 'statistics'],
    ['What is the number of manuals?', 'statistics'],
    ['How many blocked users are there?', 'statistics'],
    ['How many users are blocked?', 'statistics'],
    ['How many suspended users are there?', 'statistics'],
    ['How many users are suspended?', 'statistics'],
    ['How many requests are pending?', 'statistics'],
    ['How many requests are currently pending?', 'statistics'],
    ['How many pending access requests do admins have?', 'statistics'],
    ['How many active admins are there?', 'statistics'],
    ['How many admins are currently inactive?', 'statistics'],
    ['activity summary', 'statistics'],
    ['store stats', 'statistics'],
    ['store activity', 'statistics'],
    ['overall stats', 'statistics'],
    ['What are my overall permissions?', 'account'],
    ['Who is the owner?', 'account'],
    ['What resources are available?', 'browse'],
  ])('routes clear question "%s" to %s without classification', (question, intent) => {
    expect(routeAssistantIntentWithRules(question, [], undefined, resources)).toMatchObject({
      intent,
    });
  });

  it.each(['How many admins are currently blocked?', 'How many suspended administrators?'])(
    'does not guess at unavailable prior admin roles for "%s"',
    (question) => {
      expect(routeAssistantIntentWithRules(question, [], undefined, resources)).toMatchObject({
        intent: 'unclear',
      });
    },
  );

  it.each([
    'How many pending admins?',
    'How many admins are pending?',
    'How many admins are still pending?',
  ])('does not treat pending accounts as admins for "%s"', (question) => {
    expect(routeAssistantIntentWithRules(question, [], undefined, resources)).toMatchObject({
      intent: 'unclear',
    });
  });

  it.each([
    'How many users are not active?',
    'How many users are no longer active?',
    "How many users aren't active?",
    'How many users have not been active?',
    'How many admins have not been active?',
  ])('does not guess at a negated status count for "%s"', (question) => {
    expect(routeAssistantIntentWithRules(question, [], undefined, resources)).toMatchObject({
      intent: 'unclear',
    });
  });

  it('does not route a file-content summary to the provider', () => {
    expect(
      routeAssistantIntentWithRules('Summarize the Python Guide', [], undefined, resources),
    ).toMatchObject({ intent: 'unclear' });
    expect(
      routeAssistantIntentWithRules(
        'Summarize it',
        [
          { role: 'user', content: 'Find the Python Guide' },
          { role: 'assistant', content: 'I found the guide.' },
        ],
        'resource_lookup',
        resources,
      ),
    ).toMatchObject({ intent: 'unclear' });
  });

  it('routes a short group question as a follow-up to a prior statistic', () => {
    expect(
      routeAssistantIntentWithRules(
        'What about admins?',
        [
          { role: 'user', content: 'How many active users are there?' },
          { role: 'assistant', content: 'There are two active users.' },
        ],
        'statistics',
        resources,
      ),
    ).toMatchObject({ intent: 'follow_up' });
  });

  it.each([
    'What permissions do I have?',
    'Do I have admin permissions?',
    'Am I an admin?',
    'Which role am I?',
  ])('routes self-account question "%s" to account context', (question) => {
    expect(routeAssistantIntentWithRules(question, [], undefined, resources)).toMatchObject({
      intent: 'account',
    });
  });

  it('recognizes natural resource requests by phrasing and known title', () => {
    expect(
      routeAssistantIntentWithRules('I need the Python guide', [], undefined, resources),
    ).toMatchObject({ intent: 'resource_lookup', searchTerms: ['python'] });
    expect(
      routeAssistantIntentWithRules('Python Guide please', [], undefined, resources),
    ).toMatchObject({ intent: 'resource_lookup' });
  });

  it.each(['How can I download the Python Guide?', 'Where can I find the Python Guide?'])(
    'routes named-item retrieval phrasing "%s" to the catalog',
    (question) => {
      expect(routeAssistantIntentWithRules(question, [], undefined, resources)).toMatchObject({
        intent: 'resource_lookup',
      });
    },
  );

  it('searches for an unavailable item when the question asks how to download it', () => {
    expect(
      routeAssistantIntentWithRules('How can I download the Rust Guide?', [], undefined, resources),
    ).toMatchObject({ intent: 'resource_lookup', searchTerms: ['rust'] });
  });

  it('routes a troubleshooting question about a known resource to help', () => {
    expect(
      routeAssistantIntentWithRules("Why doesn't the Python Guide open?", [], undefined, resources),
    ).toMatchObject({ intent: 'help' });
  });

  it('searches for a named resource when the user says they cannot find it', () => {
    expect(
      routeAssistantIntentWithRules("I can't find the Python Guide", [], undefined, resources),
    ).toMatchObject({ intent: 'resource_lookup', searchTerms: ['python'] });
  });

  it('searches for a catalog item even when it is not in the active resources', () => {
    expect(
      routeAssistantIntentWithRules("I can't find the Rust guide", [], undefined, resources),
    ).toMatchObject({ intent: 'resource_lookup', searchTerms: ['rust'] });
  });

  it('keeps a failed attempt to find instructions in help', () => {
    expect(
      routeAssistantIntentWithRules(
        "I can't find how to search for files",
        [],
        undefined,
        resources,
      ),
    ).toMatchObject({ intent: 'help' });
  });

  it('does not treat a catalog noun in a troubleshooting question as a lookup', () => {
    expect(
      routeAssistantIntentWithRules('My files are not loading', [], undefined, resources),
    ).toMatchObject({ intent: 'help' });
  });

  it.each(['Find a file about Python', 'Show me resources about onboarding'])(
    'routes topic-focused catalog request "%s" to resource lookup',
    (question) => {
      expect(routeAssistantIntentWithRules(question, [], undefined, resources)).toMatchObject({
        intent: 'resource_lookup',
      });
    },
  );

  it('searches topic-qualified catalog requests using "for" instead of browsing recent items', () => {
    expect(
      routeAssistantIntentWithRules('Show me files for onboarding', [], undefined, resources),
    ).toMatchObject({ intent: 'resource_lookup', searchTerms: ['onboarding'] });
  });

  it('routes procedural search questions to help instead of retrieving catalog items', () => {
    expect(
      routeAssistantIntentWithRules(
        'How do I search for files about Python?',
        [],
        undefined,
        resources,
      ),
    ).toMatchObject({ intent: 'help' });
  });

  it('routes procedural find questions to help instead of catalog lookup', () => {
    expect(
      routeAssistantIntentWithRules('How do I find files about Python?', [], undefined, resources),
    ).toMatchObject({ intent: 'help' });
  });

  it('clarifies an unspecified request count instead of assuming pending access requests', () => {
    expect(
      routeAssistantIntentWithRules('How many requests?', [], undefined, resources),
    ).toMatchObject({
      intent: 'unclear',
    });
  });

  it('keeps an unqualified catalog request as browse', () => {
    expect(
      routeAssistantIntentWithRules('Show me recent resources', [], undefined, resources),
    ).toMatchObject({ intent: 'browse' });
  });

  it.each([
    'Give me all files',
    'List every available document',
    'All resources',
    'Show me all the files in my store',
    'Give me every guide',
  ])('routes broad catalog request "%s" to browse', (question) => {
    expect(routeAssistantIntentWithRules(question, [], undefined, resources)).toMatchObject({
      intent: 'browse',
    });
  });

  it('keeps a topic-filtered all-files request as a focused lookup', () => {
    expect(
      routeAssistantIntentWithRules('Find all files about Python', [], undefined, resources),
    ).toMatchObject({ intent: 'resource_lookup' });
  });

  it('routes a help request with a follow-up reference to help', () => {
    expect(
      routeAssistantIntentWithRules(
        'Can you explain this permission?',
        [{ role: 'user', content: 'Find the Python guide.' }],
        'resource_lookup',
        resources,
      ),
    ).toMatchObject({ intent: 'help' });
  });

  it('routes a general how-to follow-up to help instead of inheriting resource intent', () => {
    expect(
      routeAssistantIntentWithRules(
        'How do I use this permission?',
        [{ role: 'user', content: 'Find the Python guide.' }],
        'resource_lookup',
        resources,
      ),
    ).toMatchObject({ intent: 'help' });
  });

  it('keeps an explicit referential follow-up on the previous account intent', () => {
    expect(
      routeAssistantIntentWithRules(
        'Tell me more about those accounts.',
        [{ role: 'user', content: 'Which accounts are active?' }],
        'account',
        resources,
      ),
    ).toMatchObject({ intent: 'follow_up' });
  });

  it('does not interpret a need-for-help phrase as a resource lookup', () => {
    expect(
      routeAssistantIntentWithRules('I need help with admin permissions', [], undefined, resources),
    ).toMatchObject({ intent: 'help' });
  });

  it('routes a get-me-help request to help without treating its topic as a resource', () => {
    expect(
      routeAssistantIntentWithRules('Get me help with admin permissions', [], undefined, resources),
    ).toMatchObject({ intent: 'help' });
  });

  it('still routes help phrasing that asks to find a named resource to lookup', () => {
    expect(
      routeAssistantIntentWithRules('Help me find the Python Guide', [], undefined, resources),
    ).toMatchObject({ intent: 'resource_lookup' });
  });

  it('leaves genuinely ambiguous wording for the structured classifier', () => {
    expect(
      routeAssistantIntentWithRules(
        'Something for the board presentation',
        [],
        undefined,
        resources,
      ),
    ).toBeUndefined();
  });

  it('routes a clear follow-up using the preceding intent', () => {
    expect(
      routeAssistantIntentWithRules(
        'Can you send that?',
        [{ role: 'user', content: 'Find the Python guide.' }],
        'resource_lookup',
        resources,
      ),
    ).toMatchObject({ intent: 'follow_up' });
  });

  it.each(['Can you send that again?', 'Can you download it to the group?'])(
    'keeps referenced resource request "%s" on the previous intent',
    (question) => {
      expect(
        routeAssistantIntentWithRules(
          question,
          [{ role: 'user', content: 'Find the Python guide.' }],
          'resource_lookup',
          resources,
        ),
      ).toMatchObject({ intent: 'follow_up' });
    },
  );

  it('treats a short request for more as a follow-up when prior context exists', () => {
    expect(
      routeAssistantIntentWithRules(
        'Can you tell me more?',
        [{ role: 'user', content: 'Find the Python guide.' }],
        'resource_lookup',
        resources,
      ),
    ).toMatchObject({ intent: 'follow_up' });
  });

  it('does not carry resource intent into a clear new topic mentioning "more"', () => {
    expect(
      routeAssistantIntentWithRules(
        'Can you tell me more about admin permissions?',
        [{ role: 'user', content: 'Find the Python guide.' }],
        'resource_lookup',
        resources,
      ),
    ).toMatchObject({ intent: 'help' });
  });

  it('does not carry resource intent into a new question about permissions', () => {
    expect(
      routeAssistantIntentWithRules(
        'What does this permission do?',
        [{ role: 'user', content: 'Find the Python guide.' }],
        'resource_lookup',
        resources,
      ),
    ).toMatchObject({ intent: 'help' });
  });

  it('routes a new account question ahead of an unrelated prior resource intent', () => {
    expect(
      routeAssistantIntentWithRules(
        'What is their role?',
        [{ role: 'user', content: 'Find the Python guide.' }],
        'resource_lookup',
        resources,
      ),
    ).toMatchObject({ intent: 'account' });
  });

  it('does not inherit resource context for a new concept phrased as an embedded question', () => {
    expect(
      routeAssistantIntentWithRules(
        'Can you tell me what this permission is?',
        [{ role: 'user', content: 'Find the Python guide.' }],
        'resource_lookup',
        resources,
      ),
    ).toMatchObject({ intent: 'help' });
  });

  it('does not match an active title inside a longer unrelated word', () => {
    const shortTitleResources = [createMockResource({ id: 'resource:art', title: 'Art' })];

    expect(
      routeAssistantIntentWithRules(
        'I read an article about permissions.',
        [],
        undefined,
        shortTitleResources,
      ),
    ).toBeUndefined();
  });

  it('validates classifier output and turns low-confidence results into unclear', () => {
    expect(
      parseAssistantIntent(
        '{"intent":"resource_lookup","searchTerms":["python"],"confidence":0.9}',
      ),
    ).toMatchObject({ intent: 'resource_lookup', searchTerms: ['python'], confidence: 0.9 });
    expect(
      parseAssistantIntent('{"intent":"account","searchTerms":[],"confidence":0.2}'),
    ).toMatchObject({ intent: 'unclear', confidence: 0.2 });
    expect(
      parseAssistantIntent(
        '{"intent":"resource_lookup","searchTerms":["python"],"confidence":0.9,"permissions":["all"]}',
      ),
    ).toBeNull();
    expect(parseAssistantIntent('not JSON')).toBeNull();
  });
});
