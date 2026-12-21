// How the extension and the editor use an alternative's `sentence_fit` and
// `edit` from /v2.4/check (source/shared/alerts.ts, requests.ts).
import {describe, expect, it} from 'vitest';

import {
  llmRequestOnHover,
  llmRequestOnOpen,
  needsRewrite,
  rephraseByHand,
  asRephraseMode,
  rephraseModeOf,
  resolveAlternative,
  relocateAlert,
} from '@witty/core/alerts';
import {buildLLMSuggestionBody} from '@witty/core/ApiServices/requests';
import {adjustAlertPositions} from '@witty/core/ApiServices/checkService';

const sentence = 'Wir suchen einen erfahrenen Fachmann.';
// The sentence starts at 100 in the checked text, as in a longer paragraph.
const alert = {
  absOffset: 128,
  startOffset: 128,
  endOffset: 136,
  data: {
    text: 'Fachmann',
    language: 'de',
    fullSentence: {raw: sentence, range: [100, 137]},
    alternatives: [
      {
        text: 'Fachkraft',
        sentence_fit: 'edit',
        edit: {start: 111, end: 136, text: 'eine erfahrene Fachkraft'},
      },
      {text: 'Fachfrau*Fachmann', sentence_fit: 'rewrite'},
      {text: 'Fachmensch', sentence_fit: 'fits'},
      {text: 'Expertin'},
      {text: ' ', remove: true},
    ],
  },
} as any;

describe('resolveAlternative with an edit', () => {
  it('replaces the edit range, relative to the flagged text', () => {
    expect(resolveAlternative('Fachkraft', null, alert)).toEqual({
      text: 'eine erfahrene Fachkraft',
      scope: 'edit',
      from: -17,
      to: 8,
      original: 'einen erfahrenen Fachmann',
    });
  });

  it('prefers the edit to an LLM rewrite, which the rules made unneeded', () => {
    const llm = new Map([['Fachkraft', 'Wir suchen eine Fachkraft.']]);
    expect(resolveAlternative('Fachkraft', llm, alert).scope).toBe('edit');
  });

  it('ignores an edit outside the sentence it was checked in', () => {
    const stray = {
      ...alert,
      data: {
        ...alert.data,
        alternatives: [
          {
            text: 'Fachkraft',
            sentence_fit: 'edit',
            edit: {start: 90, end: 136, text: 'x'},
          },
        ],
      },
    };
    expect(resolveAlternative('Fachkraft', null, stray)).toEqual({
      text: 'Fachkraft',
      scope: 'alert',
    });
  });

  it('works as before without an alert', () => {
    expect(resolveAlternative('Fachkraft', null)).toEqual({
      text: 'Fachkraft',
      scope: 'alert',
    });
  });
});

describe('which alternatives need the LLM', () => {
  it('needs it only for a rewrite or an unchecked alternative', () => {
    const names = alert.data.alternatives
      .filter(needsRewrite)
      .map((a: {text: string}) => a.text);
    expect(names).toEqual(['Fachfrau*Fachmann', 'Expertin']);
  });

  it('leaves a rewrite to the user only where no AI rewrites it', () => {
    const byHand = (aiRewrites: boolean) =>
      alert.data.alternatives
        .filter((a: any) => rephraseByHand(a, aiRewrites))
        .map((a: {text: string}) => a.text);
    // Only what the API judged a rewrite: an unchecked alternative may fit.
    expect(byHand(false)).toEqual(['Fachfrau*Fachmann']);
    expect(byHand(true)).toEqual([]);
  });

  it('leaves an inspiration the API made from a rewrite to the user', () => {
    // The API sends one when it will not rewrite the sentence for this
    // request, whatever the client believes about AI suggestions.
    const inspiration = {
      text: 'Fachfrau*Fachmann',
      inspiration: true,
      sentence_fit: 'rewrite',
    } as any;
    expect(needsRewrite(inspiration)).toBe(false);
    expect(rephraseByHand(inspiration, true)).toBe(true);
  });

  it('sends only those to /v1.0/rephrase', () => {
    const body = buildLLMSuggestionBody(alert.data.fullSentence, alert);
    expect(body.alternatives.map((a) => a.text)).toEqual([
      'Fachfrau*Fachmann',
      'Expertin',
    ]);
  });

  it.each([
    ['on_open', true],
    // An alternative fits, so the LLM waits for the user's choice.
    ['on_demand', false],
    ['never', false],
  ])('asks when the popover opens in %s mode: %s', (mode, expected) => {
    expect(llmRequestOnOpen(mode, alert.data.alternatives)).toBe(expected);
  });

  it('asks on opening in on_demand mode when nothing fits', () => {
    const onlyRewrites = [
      {text: 'a', sentence_fit: 'rewrite'},
      {text: 'b'},
    ] as any;
    expect(llmRequestOnOpen('on_demand', onlyRewrites)).toBe(true);
  });

  it.each([
    ['on_demand', 'Fachfrau*Fachmann', true],
    ['on_demand', 'Fachkraft', false],
    ['on_demand', 'Fachmensch', false],
    // Asked already on opening, or not at all.
    ['on_open', 'Fachfrau*Fachmann', false],
    ['never', 'Fachfrau*Fachmann', false],
  ])('in %s mode, hovering %s asks: %s', (mode, text, expected) => {
    const alternative = alert.data.alternatives.find(
      (a: {text: string}) => a.text === text
    );
    expect(llmRequestOnHover(mode, alternative)).toBe(expected);
  });

  it('does not ask when every alternative fits', () => {
    const fitting = [{text: 'a', sentence_fit: 'fits'}] as any;
    expect(llmRequestOnOpen('on_open', fitting)).toBe(false);
  });
});

describe('the rephrase mode in /v2.0/features', () => {
  it.each(['on_demand', 'on_open', 'never'])('reads %s', (mode) => {
    expect(rephraseModeOf({features: {llm: {available: true, mode}}})).toBe(
      mode
    );
  });

  it.each([
    ['an API without the field', {features: {llm: {available: true}}}],
    ['an unknown value', {features: {llm: {mode: 'always'}}}],
    ['no answer', null],
  ])('asks on opening for %s', (_, features) => {
    expect(rephraseModeOf(features)).toBe('on_open');
  });
});

describe('an edit stays with its alert when the alert moves', () => {
  it('is ignored when it does not cover the flagged text', () => {
    const short = {
      ...alert,
      data: {
        ...alert.data,
        alternatives: [
          {
            text: 'Fachkraft',
            sentence_fit: 'edit',
            edit: {start: 111, end: 130, text: 'eine erfahrene'},
          },
        ],
      },
    };
    expect(resolveAlternative('Fachkraft', null, short).scope).toBe('alert');
  });

  it('follows a cached sentence to its new place in the text', () => {
    // The same sentence, now at 40 instead of 100.
    const moved = relocateAlert(alert, {
      raw: sentence,
      range: [40, 77],
    } as any);

    expect(resolveAlternative('Fachkraft', null, moved)).toEqual({
      text: 'eine erfahrene Fachkraft',
      scope: 'edit',
      from: -17,
      to: 8,
      original: 'einen erfahrenen Fachmann',
    });
    // The rephrase request locates the flagged text in its sentence.
    expect(buildLLMSuggestionBody(moved.data.fullSentence, moved).start).toBe(
      28
    );
  });

  it('stays consistent with absOffset after a local edit', () => {
    const [shifted] = adjustAlertPositions([alert], 0, 0, 5);

    expect(resolveAlternative('Fachkraft', null, shifted)).toEqual(
      resolveAlternative('Fachkraft', null, alert)
    );
  });
});

describe('a stored rephrase mode', () => {
  it.each(['on_demand', 'on_open', 'never'])('reads %s', (mode) => {
    expect(asRephraseMode(mode)).toBe(mode);
  });

  it.each([
    ['a missing value', undefined],
    ['an unknown value', 'always'],
    ['a value of another type', {mode: 'never'}],
  ])('asks on opening for %s', (_, stored) => {
    expect(asRephraseMode(stored)).toBe('on_open');
  });
});
