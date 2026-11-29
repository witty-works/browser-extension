const {
  test,
  expect,
  signIn,
  typeAndWaitForHighlights,
  alternativeBoxes,
  openPopoverForWord,
} = require('./helpers/extension');
const { authResponse, FEATURES, GERMAN_TEXT } = require('./helpers/mockApi');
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

/** AI suggestions on, the given rephrase mode, and every rephrase recorded. */
const withLlm = async (context, mode) => {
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
});
