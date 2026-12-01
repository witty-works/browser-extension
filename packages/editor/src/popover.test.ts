// @vitest-environment happy-dom
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {TextSelection} from '@tiptap/pm/state';

// The e2e suite's canned API: the same sample text and alerts.
import {
  checkResponse,
  GERMAN_TEXT,
  SAMPLE_TEXT,
} from '@witty/test-fixtures/mockApi';
import {
  type EditorSettings,
  type EditorStatus,
  mount,
  type WittyEditorHandle,
} from './mount';

// Unit tests can only dispatch synthetic events, which the popover ignores
// for actions that change the text (trustedEvent.ts). Unless a test turns it
// off, this stands in for the user's own click or key press.
const trust = vi.hoisted(() => {
  return {synthetic: true};
});
vi.mock('@witty/core/trustedEvent', () => {
  return {
    isTrustedEvent: (event: Event) => trust.synthetic || event.isTrusted,
  };
});

let handle: WittyEditorHandle | undefined;
let statuses: EditorStatus[];
let rephraseCalls: number;
let rephraseBodies: Record<string, unknown>[];
/** How the next rephrase request is answered. */
let rephrase: () => Promise<Response>;
/** `llm.mode` in /v2.0/features; undefined leaves it out, as older APIs do. */
let llmMode: string | undefined;
/** The headers each /v2.0/features request was sent with. */
let featuresHeaders: Record<string, string>[];
/** Resolves when /v2.0/features may answer; tests can hold it back. */
let featuresGate: Promise<void>;
/** /v2.0/features does not get through, as offline or refused by CORS. */
let featuresFail: boolean;
/** Changes the canned /v2.4/check response before it is sent. */
let adjustCheck: (response: any) => any;

beforeEach(() => {
  trust.synthetic = true;
  statuses = [];
  rephraseCalls = 0;
  rephraseBodies = [];
  rephrase = async () =>
    new Response(JSON.stringify({sentence: '', results: {}}), {status: 200});
  llmMode = undefined;
  featuresHeaders = [];
  featuresGate = Promise.resolve();
  featuresFail = false;
  adjustCheck = (response) => response;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/v2.0/features')) {
        featuresHeaders.push({...(init?.headers as Record<string, string>)});
        await featuresGate;
        if (featuresFail) {
          await new Promise((resolve) => setTimeout(resolve, 1));
          throw new TypeError('Failed to fetch');
        }
        const llm = {available: true, ...(llmMode ? {mode: llmMode} : {})};
        return new Response(JSON.stringify({features: {llm}}), {status: 200});
      }
      if (url.endsWith('/v1.0/rephrase')) {
        rephraseCalls += 1;
        rephraseBodies.push(JSON.parse(String(init.body)));
        return rephrase();
      }
      const {text} = JSON.parse(String(init.body));
      return new Response(JSON.stringify(adjustCheck(checkResponse(text))), {
        status: 200,
      });
    })
  );
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const mountEditor = (options: Parameters<typeof mount>[1] = {}) => {
  const element = document.createElement('div');
  document.body.append(element);
  handle = mount(element, {
    endpoint: 'https://api.example/',
    content: `<p>${SAMPLE_TEXT}</p>`,
    delay: 0,
    llmAlternatives: true,
    onStatus: (status) => statuses.push(status),
    ...options,
  });
  return handle;
};

const lastAlertCount = () => {
  const last = statuses.at(-1);
  return last?.state === 'idle' ? last.alerts : undefined;
};

/** Put the caret in `word` and press the extension's shortcut. */
const openPopoverOn = (
  editor: WittyEditorHandle,
  word: string,
  text = SAMPLE_TEXT
) => {
  const {view} = editor.editor;
  const pos = 1 + text.indexOf(word) + 1;
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, pos))
  );
  view.dom.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'W',
      code: 'KeyW',
      keyCode: 87,
      altKey: true,
      shiftKey: true,
      bubbles: true,
    })
  );
};

const popover = () => document.getElementById('witty-works-ext-popover');

/** Escape, as a user closes it; React unmounts it asynchronously. */
const closePopover = async () => {
  document.dispatchEvent(
    new KeyboardEvent('keydown', {key: 'Escape', bubbles: true})
  );
  await vi.waitFor(() => expect(popover()).toBeNull());
};

describe('popover in the editor', () => {
  it('reports the lower alert count after "ignore once"', async () => {
    const editor = mountEditor();
    await vi.waitFor(() => expect(lastAlertCount()).toBeGreaterThan(1));
    const before = lastAlertCount()!;

    openPopoverOn(editor, 'guys');
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    const ignore = [...document.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Ignore once')
    );
    ignore!.click();

    await vi.waitFor(() => expect(lastAlertCount()).toBe(before - 1));
  });

  it('asks for rewrites again after the config changed', async () => {
    const editor = mountEditor();
    await vi.waitFor(() => expect(lastAlertCount()).toBeGreaterThan(0));

    openPopoverOn(editor, 'guys');
    await vi.waitFor(() => expect(rephraseCalls).toBe(1));
    // The API checks the editor's minimum version on this request too.
    expect(rephraseBodies[0].client).toMatch(/^witty-editor:\d+\.\d+\.\d+/);
    await closePopover();

    editor.setConfig({german_gender_ending: ':in'});
    await vi.waitFor(() => expect(lastAlertCount()).toBeGreaterThan(0));
    openPopoverOn(editor, 'guys');

    await vi.waitFor(() => expect(rephraseCalls).toBe(2));
  });

  it('follows updateSettings from the next popover on', async () => {
    const changes: EditorSettings[] = [];
    const editor = mountEditor({
      llmAlternatives: false,
      onSettingsChange: (settings) => changes.push(settings),
    });
    await vi.waitFor(() => expect(lastAlertCount()).toBeGreaterThan(0));

    // Off, as mounted: the popover asks for no rewrites.
    openPopoverOn(editor, 'guys');
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rephraseCalls).toBe(0);
    await closePopover();

    editor.updateSettings({llmAlternatives: true});

    expect(editor.getSettings().llmAlternatives).toBe(true);
    expect(changes.map((settings) => settings.llmAlternatives)).toEqual([true]);
    openPopoverOn(editor, 'guys');
    await vi.waitFor(() => expect(rephraseCalls).toBe(1));
    await closePopover();

    // Setting what is already set changes nothing.
    editor.updateSettings({llmAlternatives: true});
    expect(changes).toHaveLength(1);

    editor.updateSettings({llmAlternatives: false});

    expect(changes.map((settings) => settings.llmAlternatives)).toEqual([
      true,
      false,
    ]);
    openPopoverOn(editor, 'chairman');
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rephraseCalls).toBe(1);
  });

  it('retries rewrites that failed', async () => {
    rephrase = async () => new Response('{}', {status: 401});
    const editor = mountEditor();
    await vi.waitFor(() => expect(lastAlertCount()).toBeGreaterThan(0));

    openPopoverOn(editor, 'guys');
    await vi.waitFor(() => expect(rephraseCalls).toBe(1));
    await closePopover();
    openPopoverOn(editor, 'guys');

    await vi.waitFor(() => expect(rephraseCalls).toBe(2));
  });

  it('ignores a rewrite that arrives after destroy', async () => {
    let answer: (response: Response) => void = () => undefined;
    rephrase = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    const editor = mountEditor();
    await vi.waitFor(() => expect(lastAlertCount()).toBeGreaterThan(0));
    openPopoverOn(editor, 'guys');
    await vi.waitFor(() => expect(rephraseCalls).toBe(1));

    editor.destroy();
    handle = undefined;
    answer(
      new Response(JSON.stringify({sentence: '', results: {}}), {status: 200})
    );

    // An update to the unmounted root would surface as an unhandled error.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(popover()).toBeNull();
  });
});

const alternativeButton = (label: string) =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      '.witty-works-ext-wittyworks-popover-alternative-btn'
    ),
  ].find(
    // Without the marker a button may end with (✨ AI rewrite, ✎ by hand).
    (button) => button.textContent?.replace(/ [✨✎]$/u, '') === label
  );

describe('applying from the popover', () => {
  it('replaces the word, closes the popover, and undoes in one step', async () => {
    const editor = mountEditor();
    await vi.waitFor(() => expect(lastAlertCount()).toBeGreaterThan(0));

    openPopoverOn(editor, 'guys');
    await vi.waitFor(() => expect(alternativeButton('everyone')).toBeDefined());
    // The popover applies on pointerdown, before focus leaves the editor.
    alternativeButton('everyone')!.dispatchEvent(
      new PointerEvent('pointerdown', {bubbles: true})
    );

    await vi.waitFor(() => expect(popover()).toBeNull());
    expect(editor.getText()).toContain('Hey everyone,');

    editor.editor.commands.undo();
    expect(editor.getText()).toContain('Hey guys,');
  });

  it('ignores a click or key press a page script dispatches', async () => {
    const editor = mountEditor();
    await vi.waitFor(() => expect(lastAlertCount()).toBeGreaterThan(0));

    openPopoverOn(editor, 'guys');
    await vi.waitFor(() => expect(alternativeButton('everyone')).toBeDefined());
    trust.synthetic = false;
    const button = alternativeButton('everyone')!;
    button.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}));
    button.dispatchEvent(
      new KeyboardEvent('keydown', {key: 'Enter', bubbles: true})
    );
    button.dispatchEvent(
      new KeyboardEvent('keydown', {key: ' ', bubbles: true})
    );
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(popover()).not.toBeNull();
    expect(editor.getText()).toContain('Hey guys,');
  });

  it('applies on Enter from the user', async () => {
    const editor = mountEditor();
    await vi.waitFor(() => expect(lastAlertCount()).toBeGreaterThan(0));

    openPopoverOn(editor, 'guys');
    await vi.waitFor(() => expect(alternativeButton('everyone')).toBeDefined());
    alternativeButton('everyone')!.dispatchEvent(
      new KeyboardEvent('keydown', {key: 'Enter', bubbles: true})
    );

    await vi.waitFor(() => expect(popover()).toBeNull());
    expect(editor.getText()).toContain('Hey everyone,');
  });

  it('moves to the next alert', async () => {
    const editor = mountEditor();
    await vi.waitFor(() => expect(lastAlertCount()).toBeGreaterThan(1));

    openPopoverOn(editor, 'guys');
    await vi.waitFor(() => expect(popover()?.textContent).toContain('1 of'));
    popover()!
      .querySelector<HTMLButtonElement>('button[aria-label="Next result"]')!
      .click();

    await vi.waitFor(() => expect(popover()?.textContent).toContain('2 of'));
  });
});

describe('rewrite preview', () => {
  /** The preview wrapper a button is described by, if any. */
  const previewOf = (button: HTMLButtonElement): HTMLElement | null => {
    const id = button.getAttribute('aria-describedby');
    return id ? document.getElementById(id) : null;
  };

  it('shows the rewrite on keyboard focus and describes the button with it', async () => {
    rephrase = async () =>
      new Response(
        JSON.stringify({
          sentence: 'Hey guys, the chairman will assume the leadership role.',
          results: {
            everyone:
              'Hey everyone, the chair will assume the leadership role.',
          },
        }),
        {status: 200}
      );
    const editor = mountEditor();
    await vi.waitFor(() => expect(lastAlertCount()).toBeGreaterThan(0));

    openPopoverOn(editor, 'guys');
    await vi.waitFor(() =>
      expect(previewOf(alternativeButton('everyone')!)).not.toBeNull()
    );
    const button = alternativeButton('everyone')!;
    const preview = previewOf(button)!;
    // The whole-sentence rewrite, as a diff against the sentence.
    expect(preview.querySelector('ins')?.textContent).toContain('everyone');
    expect(preview.textContent).toContain('chair will');
    expect(preview.style.visibility).toBe('hidden');

    button.focus();
    await vi.waitFor(() => expect(preview.style.visibility).toBe('visible'));

    button.blur();
    await vi.waitFor(() => expect(preview.style.visibility).toBe('hidden'));
  });

  it('describes the buttons with nothing until the rewrites arrive', async () => {
    rephrase = () => new Promise<Response>(() => {});
    const editor = mountEditor();
    await vi.waitFor(() => expect(lastAlertCount()).toBeGreaterThan(0));

    openPopoverOn(editor, 'guys');
    await vi.waitFor(() => expect(alternativeButton('everyone')).toBeDefined());
    expect(
      alternativeButton('everyone')!.hasAttribute('aria-describedby')
    ).toBe(false);
  });
});

describe('ignore once', () => {
  it('keeps the term ignored when the text is checked again', async () => {
    const editor = mountEditor();
    await vi.waitFor(() => expect(lastAlertCount()).toBeGreaterThan(1));
    const before = lastAlertCount()!;

    openPopoverOn(editor, 'guys');
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    [...document.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Ignore once'))!
      .click();
    await vi.waitFor(() => expect(lastAlertCount()).toBe(before - 1));

    // A new key forces every sentence to be checked again.
    editor.setApiKey('another-key');
    await vi.waitFor(() =>
      expect(statuses.at(-1)).toMatchObject({state: 'idle'})
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lastAlertCount()).toBe(before - 1);
  });
});

/** The German sample: "Fachkraft" carries the API's edit, "Fachfrau*Fachmann" needs a rewrite. */
describe('alternatives that fit the sentence', () => {
  const mountGerman = (options: Parameters<typeof mount>[1] = {}) =>
    mountEditor({content: `<p>${GERMAN_TEXT}</p>`, ...options});

  it("applies the API's edit, which changes the words around the flagged one", async () => {
    const editor = mountGerman({llmAlternatives: false});
    await vi.waitFor(() => expect(lastAlertCount()).toBe(1));

    openPopoverOn(editor, 'Fachmann', GERMAN_TEXT);
    await vi.waitFor(() =>
      expect(alternativeButton('Fachkraft')).toBeDefined()
    );
    alternativeButton('Fachkraft')!.dispatchEvent(
      new PointerEvent('pointerdown', {bubbles: true})
    );

    await vi.waitFor(() =>
      expect(editor.getText()).toBe('Wir suchen eine erfahrene Fachkraft.')
    );
  });

  it('without AI rewrites, says which alternatives need the sentence rephrased', async () => {
    const editor = mountGerman({llmAlternatives: false});
    await vi.waitFor(() => expect(lastAlertCount()).toBe(1));

    openPopoverOn(editor, 'Fachmann', GERMAN_TEXT);
    await vi.waitFor(() =>
      expect(alternativeButton('Fachfrau*Fachmann')).toBeDefined()
    );
    const rewrite = alternativeButton('Fachfrau*Fachmann')!;
    expect(rewrite.title).toBe(
      'Fachfrau*Fachmann (Rephrase the sentence to match)'
    );
    expect(rewrite.getAttribute('aria-label')).toBe(
      'Fachfrau*Fachmann, Rephrase the sentence to match'
    );
    // Seen on the button too, as touch users get no hover.
    expect(rewrite.textContent).toContain('✎');
    // One the rules fit or edit needs no rephrasing.
    expect(alternativeButton('Fachkraft')!.title).toBe('Fachkraft');
    expect(alternativeButton('Fachkraft')!.textContent).not.toContain('✎');
  });

  it('an inspiration the API made from a rewrite says so, even with AI on', async () => {
    adjustCheck = (canned) => {
      // A copy: the canned alerts are shared with the other tests.
      const response = structuredClone(canned);
      for (const result of response.results) {
        for (const alternative of result.alternatives ?? []) {
          if (alternative.text === 'Fachfrau*Fachmann') {
            alternative.inspiration = true;
            alternative.context = '💡';
          }
        }
      }
      return response;
    };
    const editor = mountGerman({llmAlternatives: true});
    await vi.waitFor(() => expect(lastAlertCount()).toBe(1));

    openPopoverOn(editor, 'Fachmann', GERMAN_TEXT);
    await vi.waitFor(() =>
      expect(alternativeButton('Fachfrau*Fachmann')).toBeDefined()
    );
    const inspiration = alternativeButton('Fachfrau*Fachmann')!;
    expect(inspiration.title).toBe(
      'Fachfrau*Fachmann (Rephrase the sentence to match)'
    );
    expect(inspiration.textContent).not.toContain('✨');
    // No preview of the sentence with the word swapped in, which would be
    // wrong; the note shows on focus instead.
    expect(inspiration.getAttribute('aria-describedby')).toBeNull();
    inspiration.focus();
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        'Rephrase the sentence to match'
      )
    );
    // And it is not sent to the LLM, which the API will not ask for it.
    expect(
      rephraseBodies.flatMap((body: any) =>
        (body.alternatives ?? []).map((a: {text: string}) => a.text)
      )
    ).not.toContain('Fachfrau*Fachmann');
  });

  it('applies the edit at the right place once the sentence has moved', async () => {
    const editor = mountGerman({llmAlternatives: false});
    await vi.waitFor(() => expect(lastAlertCount()).toBe(1));
    // Only the new sentence is checked; the German one comes from the cache.
    editor.editor.commands.insertContentAt(0, '<p>Hi.</p>');
    await vi.waitFor(() =>
      expect(statuses.at(-1)).toMatchObject({state: 'idle'})
    );
    const text = editor.getText();

    openPopoverOn(editor, 'Fachmann', text);
    await vi.waitFor(() =>
      expect(alternativeButton('Fachkraft')).toBeDefined()
    );
    alternativeButton('Fachkraft')!.dispatchEvent(
      new PointerEvent('pointerdown', {bubbles: true})
    );

    await vi.waitFor(() =>
      expect(editor.getText()).toBe(
        text.replace('einen erfahrenen Fachmann', 'eine erfahrene Fachkraft')
      )
    );
  });

  it('on demand, asks the LLM only once a rewrite is focused', async () => {
    llmMode = 'on_demand';
    const editor = mountGerman();
    await vi.waitFor(() => expect(lastAlertCount()).toBe(1));
    await vi.waitFor(() => expect(featuresHeaders).toHaveLength(1));

    openPopoverOn(editor, 'Fachmann', GERMAN_TEXT);
    await vi.waitFor(() =>
      expect(alternativeButton('Fachkraft')).toBeDefined()
    );
    expect(rephraseCalls).toBe(0);

    const rewrite = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '.witty-works-ext-wittyworks-popover-alternative-btn'
      ),
    ].find((button) => button.textContent?.startsWith('Fachfrau*Fachmann'));
    rewrite!.focus();

    await vi.waitFor(() => expect(rephraseCalls).toBe(1));
    // Only the alternative that needs it is rewritten.
    expect(
      (rephraseBodies[0].alternatives as {text: string}[]).map((a) => a.text)
    ).toEqual(['Fachfrau*Fachmann']);
  });

  it('never asks the LLM in "never" mode', async () => {
    llmMode = 'never';
    const editor = mountGerman();
    await vi.waitFor(() => expect(lastAlertCount()).toBe(1));

    openPopoverOn(editor, 'Fachmann', GERMAN_TEXT);
    await vi.waitFor(() =>
      expect(alternativeButton('Fachfrau*Fachmann')).toBeDefined()
    );
    alternativeButton('Fachfrau*Fachmann')!.focus();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(rephraseCalls).toBe(0);
  });

  it('asks only once the mode is known', async () => {
    llmMode = 'on_open';
    let answer!: () => void;
    featuresGate = new Promise((resolve) => (answer = resolve));
    const editor = mountGerman();
    await vi.waitFor(() => expect(lastAlertCount()).toBe(1));

    openPopoverOn(editor, 'Fachmann', GERMAN_TEXT);
    await vi.waitFor(() =>
      expect(alternativeButton('Fachkraft')).toBeDefined()
    );
    expect(rephraseCalls).toBe(0);

    answer();
    await vi.waitFor(() => expect(rephraseCalls).toBe(1));
  });

  it('asks on opening, once, when the mode cannot be read', async () => {
    featuresFail = true;
    const editor = mountGerman();
    await vi.waitFor(() => expect(lastAlertCount()).toBe(1));

    openPopoverOn(editor, 'Fachmann', GERMAN_TEXT);

    await vi.waitFor(() => expect(rephraseCalls).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(featuresHeaders).toHaveLength(1);
  });

  it('asks on opening when the API names no mode', async () => {
    const editor = mountGerman();
    await vi.waitFor(() => expect(lastAlertCount()).toBe(1));
    await vi.waitFor(() => expect(featuresHeaders).toHaveLength(1));

    openPopoverOn(editor, 'Fachmann', GERMAN_TEXT);

    await vi.waitFor(() => expect(rephraseCalls).toBe(1));
  });

  it('reads the mode without sending the key, once per editor', async () => {
    const editor = mountGerman({apiKey: 'secret-key'});
    await vi.waitFor(() => expect(lastAlertCount()).toBe(1));
    await vi.waitFor(() => expect(featuresHeaders).toHaveLength(1));
    openPopoverOn(editor, 'Fachmann', GERMAN_TEXT);
    await vi.waitFor(() => expect(rephraseCalls).toBe(1));

    expect(featuresHeaders).toHaveLength(1);
    expect(
      Object.keys(featuresHeaders[0]).map((h) => h.toLowerCase())
    ).not.toContain('x-key');
  });
});
