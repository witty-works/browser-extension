const {
  test,
  expect,
  signIn,
  typeAndWaitForHighlights,
  alternativeBoxes,
  openPopoverForWord,
  waitForHighlights,
} = require('./helpers/extension');
const {
  authResponse,
  checkResponse,
  FEATURES,
  GERMAN_TEXT,
} = require('./helpers/mockApi');
const path = require('path');
const fs = require('fs');

// The rephrase endpoint is behind a build-time flag that the test build
// leaves off (source/witty.config.json.example); the LLM tests run only in a
// build with it on. The decisions themselves are unit-tested
// (packages/editor/src/sentenceFit.test.ts).
const configPath = path.resolve(__dirname, '..', 'source', 'witty.config.json');
const rephraseEnabled = fs.existsSync(configPath)
  ? JSON.parse(fs.readFileSync(configPath, 'utf8')).REPHRASE_ENABLED === true
  : false;

/**
 * What the extension does with an alternative's `sentence_fit` and `edit`
 * from /v2.4/check: it applies the edit, which changes words around the
 * flagged one, it asks the LLM only for alternatives that need a rewrite,
 * and it marks those, since picking one costs an LLM round trip.
 */

const editorText = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('#editor');
    return el instanceof HTMLTextAreaElement ? el.value : el?.textContent || '';
  });

/**
 * AI suggestions on, the given rephrase mode, and every rephrase recorded.
 * With `hold`, rephrase requests stay unanswered, as while the LLM works.
 */
const withLlm = async (context, mode, { hold = false } = {}) => {
  const rephrased = [];
  await context.route(
    (url) => url.pathname.endsWith('/v2.0/auth'),
    (route) => {
      const auth = authResponse();
      auth.organization_config.llm_alternatives.value = true;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(auth),
      });
    }
  );
  await context.route(
    (url) => url.pathname.endsWith('/v2.0/features'),
    (route) => {
      const features = JSON.parse(JSON.stringify(FEATURES));
      features.features.llm.mode = mode;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(features),
      });
    }
  );
  await context.route(
    (url) => url.pathname.endsWith('/v1.0/rephrase'),
    (route) => {
      rephrased.push(JSON.parse(route.request().postData() || '{}'));
      if (hold) return new Promise(() => {});
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ sentence: GERMAN_TEXT, results: {} }),
      });
    }
  );
  return rephrased;
};

const pressAlternative = async (page, text) => {
  const target = (await alternativeBoxes(page)).find((b) => b.text === text);
  expect(target, `no "${text}" alternative offered`).toBeTruthy();
  // The buttons react to pointerdown (not click), so drive the mouse.
  await page.mouse.move(
    target.x + target.width / 2,
    target.y + target.height / 2
  );
  await page.mouse.down();
  await page.mouse.up();
};

const buttonTitles = (page) =>
  page.evaluate(() => {
    const titles = {};
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (
          el.classList?.contains(
            'witty-works-ext-wittyworks-popover-alternative-btn'
          )
        ) {
          titles[el.getAttribute('aria-label')] = el.getAttribute('title');
        }
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return titles;
  });

/**
 * Focuses the alternative whose text starts with `text`, as Tab would, and
 * returns what a user then gets: the texts shown above the alternatives, the
 * description a screen reader reads for the button, and where the button
 * sits before and after (it must not move under the pointer).
 */
const focusAlternative = (page, text) =>
  page.evaluate(async (prefix) => {
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.id === 'witty-works-ext-popover') return el;
        if (el.shadowRoot) {
          const hit = walk(el.shadowRoot);
          if (hit) return hit;
        }
      }
      return null;
    };
    const popover = walk(document);
    if (!popover) return null;
    const buttons = [
      ...popover.querySelectorAll(
        '.witty-works-ext-wittyworks-popover-alternative-btn'
      ),
    ];
    const index = buttons.findIndex((b) => b.textContent.startsWith(prefix));
    if (index < 0) return null;
    const button = buttons[index];
    const topBefore = button.getBoundingClientRect().top;
    button.focus();
    // Wait for the alternative's own variant to show, and a frame more for
    // whatever the focus set off (an LLM request) to render.
    const preview = popover.querySelector(`[id$="-preview-${index}"]`);
    for (let waited = 0; waited < 3000; waited += 50) {
      if (getComputedStyle(preview).visibility === 'visible') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const describedBy = button.getAttribute('aria-describedby');
    return {
      shown: [...popover.querySelectorAll('[style*="grid-area"]')]
        .filter((el) => getComputedStyle(el).visibility === 'visible')
        .map((el) => el.textContent.trim()),
      description: describedBy
        ? popover.getRootNode().getElementById(describedBy)?.textContent
        : null,
      moved: button.getBoundingClientRect().top - topBefore,
    };
  }, text);

test.describe('Alternatives that fit the sentence', () => {
  for (const fixture of ['/textarea.html', '/contenteditable.html']) {
    test(`an alternative with an edit changes the words around it on ${fixture}`, async ({
      page,
      context,
      extensionId,
    }) => {
      await signIn(context, extensionId);
      await page.goto(fixture);
      await typeAndWaitForHighlights(page, GERMAN_TEXT);
      await openPopoverForWord(page, 'Fachmann');

      await pressAlternative(page, 'Fachkraft');

      await expect
        .poll(() => editorText(page))
        .toBe('Wir suchen eine erfahrene Fachkraft.');
    });
  }

  test('an edit still applies once text is added before a checked sentence', async ({
    page,
    context,
    extensionId,
  }) => {
    await signIn(context, extensionId);
    await page.goto('/textarea.html');
    await typeAndWaitForHighlights(page, GERMAN_TEXT);
    // Only "Hi." is checked now: the German sentence keeps its alerts,
    // moved to the sentence's new place.
    await page.locator('#editor').press('Home');
    await page.keyboard.type('Hi. ');
    await expect.poll(() => editorText(page)).toBe(`Hi. ${GERMAN_TEXT}`);
    await page.waitForTimeout(1000);
    await waitForHighlights(page);
    await openPopoverForWord(page, 'Fachmann');

    await pressAlternative(page, 'Fachkraft');

    await expect
      .poll(() => editorText(page))
      .toBe('Hi. Wir suchen eine erfahrene Fachkraft.');
  });

  test('an alternative without an edit replaces only the flagged word', async ({
    page,
    context,
    extensionId,
  }) => {
    await signIn(context, extensionId);
    await page.goto('/textarea.html');
    await typeAndWaitForHighlights(page, GERMAN_TEXT);
    await openPopoverForWord(page, 'Fachmann');

    await pressAlternative(page, 'Fachperson');

    await expect
      .poll(() => editorText(page))
      .toBe('Wir suchen einen erfahrenen Fachperson.');
  });

  test('an edit is not applied over text that changed since the check', async ({
    page,
    context,
    extensionId,
  }) => {
    await signIn(context, extensionId);
    await page.goto('/textarea.html');
    await typeAndWaitForHighlights(page, GERMAN_TEXT);
    await openPopoverForWord(page, 'Fachmann');
    // Change a word inside the edit's range behind the popover's back.
    await page.evaluate(() => {
      const el = document.querySelector('#editor');
      el.value = el.value.replace('erfahrenen', 'erfahrenem');
    });

    await pressAlternative(page, 'Fachkraft');

    await expect
      .poll(() => editorText(page))
      .toBe('Wir suchen einen erfahrenem Fachkraft.');
  });

  test('marks the alternatives that need an LLM rewrite', async ({
    page,
    context,
    extensionId,
  }) => {
    test.skip(!rephraseEnabled, 'REPHRASE_ENABLED is off in this build');
    await withLlm(context, 'on_demand');
    await signIn(context, extensionId);
    await page.goto('/textarea.html');
    await typeAndWaitForHighlights(page, GERMAN_TEXT);
    await openPopoverForWord(page, 'Fachmann');

    const titles = await buttonTitles(page);
    expect(titles['Fachfrau*Fachmann, Rewrites the sentence with AI']).toBe(
      'Fachfrau*Fachmann (Rewrites the sentence with AI)'
    );
    expect(titles.Fachkraft).toBe('Fachkraft');
    expect(titles.Fachperson).toBe('Fachperson');
  });

  test('on demand, the LLM is asked only once a rewrite is hovered', async ({
    page,
    context,
    extensionId,
  }) => {
    test.skip(!rephraseEnabled, 'REPHRASE_ENABLED is off in this build');
    const rephrased = await withLlm(context, 'on_demand');
    await signIn(context, extensionId);
    await page.goto('/textarea.html');
    await typeAndWaitForHighlights(page, GERMAN_TEXT);
    await openPopoverForWord(page, 'Fachmann');
    await page.waitForTimeout(500);
    expect(rephrased).toHaveLength(0);

    const pair = (await alternativeBoxes(page)).find(
      // Its text ends in the rewrite marker.
      (b) => b.text.startsWith('Fachfrau*Fachmann')
    );
    await page.mouse.move(pair.x + pair.width / 2, pair.y + pair.height / 2);

    await expect.poll(() => rephrased.length).toBe(1);
    // Only the alternative that needs it is rewritten.
    expect(rephrased[0].alternatives.map((a) => a.text)).toEqual([
      'Fachfrau*Fachmann',
    ]);
  });

  test('on open, the LLM is asked for the rewrites right away', async ({
    page,
    context,
    extensionId,
  }) => {
    test.skip(!rephraseEnabled, 'REPHRASE_ENABLED is off in this build');
    const rephrased = await withLlm(context, 'on_open');
    await signIn(context, extensionId);
    await page.goto('/textarea.html');
    await typeAndWaitForHighlights(page, GERMAN_TEXT);
    await openPopoverForWord(page, 'Fachmann');

    await expect.poll(() => rephrased.length).toBe(1);
    expect(rephrased[0].alternatives.map((a) => a.text)).toEqual([
      'Fachfrau*Fachmann',
    ]);
  });

  test('an edit is previewed while the rewrites load', async ({
    page,
    context,
    extensionId,
  }) => {
    test.skip(!rephraseEnabled, 'REPHRASE_ENABLED is off in this build');
    const rephrased = await withLlm(context, 'on_open', { hold: true });
    await signIn(context, extensionId);
    await page.goto('/textarea.html');
    await typeAndWaitForHighlights(page, GERMAN_TEXT);
    await openPopoverForWord(page, 'Fachmann');
    await expect.poll(() => rephrased.length).toBe(1);

    const focused = await focusAlternative(page, 'Fachkraft');

    // Only its preview: no other variant shows through it.
    expect(focused.shown).toHaveLength(1);
    expect(focused.shown[0]).toContain('eine erfahrene Fachkraft');
    expect(focused.description).toContain('eine erfahrene Fachkraft');
  });

  test('a rewrite says it uses AI while it has no rewrite yet', async ({
    page,
    context,
    extensionId,
  }) => {
    test.skip(!rephraseEnabled, 'REPHRASE_ENABLED is off in this build');
    await withLlm(context, 'on_demand', { hold: true });
    // An explanation taller than any preview, so the notice above it is
    // the tallest text the popover shows.
    await context.route(
      (url) => url.pathname.endsWith('/v2.4/check'),
      (route) => {
        const { text } = JSON.parse(route.request().postData() || '{}');
        const checked = checkResponse(text || '');
        for (const result of checked.results) {
          result.explanation.text = 'A long explanation. '.repeat(15);
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(checked),
        });
      }
    );
    await signIn(context, extensionId);
    await page.goto('/textarea.html');
    await typeAndWaitForHighlights(page, GERMAN_TEXT);
    await openPopoverForWord(page, 'Fachmann');

    const focused = await focusAlternative(page, 'Fachfrau*Fachmann');

    // Shown for sighted keyboard and touch users, who get no tooltip; a
    // screen reader has it in the button's name already.
    expect(focused.shown).toHaveLength(1);
    expect(focused.shown[0]).toContain('Rewrites the sentence with AI');
    expect(focused.description).toBeNull();
    // The longer text fits the space kept for it: nothing moves.
    expect(focused.moved).toBe(0);
  });

  test('without the rephrase endpoint, nothing promises an AI rewrite', async ({
    page,
    context,
    extensionId,
  }) => {
    test.skip(rephraseEnabled, 'this build has the rephrase endpoint');
    await withLlm(context, 'on_open');
    await signIn(context, extensionId);
    await page.goto('/textarea.html');
    await typeAndWaitForHighlights(page, GERMAN_TEXT);
    await openPopoverForWord(page, 'Fachmann');

    const titles = await buttonTitles(page);
    // It says the sentence needs rephrasing, by the user rather than by AI.
    expect(titles['Fachfrau*Fachmann, Rephrase the sentence to match']).toBe(
      'Fachfrau*Fachmann (Rephrase the sentence to match)'
    );
    // And previews show, with no LLM answer to wait for.
    const focused = await focusAlternative(page, 'Fachkraft');
    expect(focused.shown).toHaveLength(1);
    expect(focused.shown[0]).toContain('eine erfahrene Fachkraft');
  });
});
