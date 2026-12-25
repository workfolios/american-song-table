import {test, expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const axePath = require.resolve('axe-core/axe.min.js');
const evidenceRoot = path.resolve('qa-artifacts');

function evidencePath(...parts) {
  const outputPath = path.join(evidenceRoot, ...parts);
  mkdirSync(path.dirname(outputPath), {recursive: true});
  return outputPath;
}

async function expectImageLoaded(locator) {
  await locator.scrollIntoViewIfNeeded();
  await expect(locator).toBeVisible();
  await expect.poll(
    () => locator.evaluate((image) =>
      image.complete && image.naturalWidth > 0 && image.naturalHeight > 0,
    ),
    {message: 'Image should finish loading with valid intrinsic dimensions'},
  ).toBe(true);
}

async function expectResource(request, url, expectedTypes, minimumBytes = 1) {
  const response = await request.get(url);
  expect(response.status(), `${url} should return HTTP 200`).toBe(200);

  const contentType = response.headers()['content-type'] ?? '';
  const allowedTypes = Array.isArray(expectedTypes) ? expectedTypes : [expectedTypes];
  expect(
    allowedTypes.some((expectedType) => contentType.includes(expectedType)),
    `${url} should use one of: ${allowedTypes.join(', ')}; received ${contentType}`,
  ).toBe(true);

  const body = await response.body();
  expect(body.length, `${url} should not be empty`).toBeGreaterThanOrEqual(minimumBytes);
}

test('approved styling renders and the page does not fall back to unstyled HTML', async ({page, request}, testInfo) => {
  const localRequestFailures = [];
  page.on('requestfailed', (failedRequest) => {
    const url = failedRequest.url();
    const isLocal = url.startsWith('http://127.0.0.1:4173/');
    const isExpectedAudioPreloadCancellation = url.includes('/assets/media/audio/');

    if (isLocal && !isExpectedAudioPreloadCancellation) {
      localRequestFailures.push(`${failedRequest.method()} ${url}`);
    }
  });

  await page.goto('/', {waitUntil: 'networkidle'});
  await page.evaluate(() => document.fonts?.ready);

  await expect(page).toHaveTitle(/Half Smile Grace/);
  await expect(page.locator('main#main-content')).toBeVisible();
  await expect(page.locator('.hero-title')).toContainText('Half');
  await expect(page.locator('.hero-title')).toContainText('Smile');
  await expect(page.locator('.hero-title')).toContainText('Grace');

  const stylesheetUrls = await page.locator('link[rel="stylesheet"]').evaluateAll((links) =>
    links.map((link) => link.href),
  );
  const pageOrigin = new URL(page.url()).origin;
  const stylesheetUrl = stylesheetUrls.find((url) => new URL(url).origin === pageOrigin);
  expect(stylesheetUrl, 'A same-origin production stylesheet should be linked').toBeTruthy();

  const stylesheetResponse = await request.get(stylesheetUrl);
  expect(stylesheetResponse.status()).toBe(200);
  expect(stylesheetResponse.headers()['content-type'] ?? '').toContain('text/css');
  const stylesheetText = await stylesheetResponse.text();
  expect(stylesheetText).toMatch(/--color-page-bg:\s*#020814/i);
  expect(stylesheetText).toMatch(/--font-serif:[^;]*Playfair Display/i);

  const rendering = await page.evaluate(() => {
    const bodyStyle = getComputedStyle(document.body);
    const hero = document.querySelector('.hero-container');
    const heroStyle = hero ? getComputedStyle(hero) : null;
    return {
      bodyBackground: bodyStyle.backgroundColor,
      bodyColor: bodyStyle.color,
      bodyFont: bodyStyle.fontFamily,
      heroDisplay: heroStyle?.display ?? null,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
  });

  expect(rendering.bodyBackground).toBe('rgb(2, 8, 20)');
  expect(rendering.bodyColor).toBe('rgb(242, 238, 232)');
  expect(rendering.bodyFont).toContain('Inter');
  expect(rendering.heroDisplay).toBe('grid');
  expect(rendering.scrollWidth).toBeLessThanOrEqual(rendering.clientWidth + 1);
  expect(localRequestFailures).toEqual([]);

  await expectImageLoaded(page.locator('.masthead-img'));
  await expectImageLoaded(page.locator('.hero-profile-img'));

  const audioSources = await page.locator('audio source[src]').evaluateAll((sources) =>
    sources.map((source) => source.getAttribute('src')).filter(Boolean),
  );
  expect(audioSources.length).toBeGreaterThanOrEqual(3);
  for (const audioSource of audioSources) {
    await expectResource(
      request,
      new URL(audioSource, page.url()).toString(),
      ['audio/mpeg', 'audio/mp3', 'application/octet-stream'],
      100_000,
    );
  }

  const projectName = testInfo.project.name;
  await page.screenshot({
    path: evidencePath('screenshots', `${projectName}-opening.png`),
    fullPage: false,
  });

  const mediaSection = page.locator('.ast-media');
  await mediaSection.scrollIntoViewIfNeeded();
  await mediaSection.screenshot({path: evidencePath('screenshots', `${projectName}-media.png`)});

  const contactSection = page.locator('.contact-section');
  await contactSection.scrollIntoViewIfNeeded();
  await contactSection.screenshot({path: evidencePath('screenshots', `${projectName}-contact.png`)});
});

test('publication downloads and mobile lead-sheet viewer are available', async ({page, request}, testInfo) => {
  await page.goto('/', {waitUntil: 'domcontentloaded'});

  const pdfHref = await page.getByRole('link', {name: 'Download Three-Page PDF'}).getAttribute('href');
  const viewerHref = await page.getByRole('link', {name: 'View Mobile Image Set'}).getAttribute('href');
  const zipHref = await page.getByRole('link', {name: 'Download All Mobile Images (.ZIP)'}).getAttribute('href');

  expect(pdfHref).toBeTruthy();
  expect(viewerHref).toBeTruthy();
  expect(zipHref).toBeTruthy();
  expect(viewerHref).toBe('mobile-lead-sheet/');

  await expectResource(request, new URL(pdfHref, page.url()).toString(), 'application/pdf', 100_000);
  await expectResource(
    request,
    new URL(zipHref, page.url()).toString(),
    ['application/zip', 'application/octet-stream', 'application/x-zip-compressed'],
    100_000,
  );

  await page.goto('/mobile-lead-sheet/', {waitUntil: 'networkidle'});
  await expect(page).toHaveTitle(/Mobile Lead Sheet/i);
  await expect(page.locator('main#lead-sheet-pages')).toBeVisible();
  await expect(page.getByRole('heading', {name: 'The Room Beside You'})).toBeVisible();

  const viewerImages = page.locator('main img');
  await expect(viewerImages).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) {
    await expectImageLoaded(viewerImages.nth(index));
  }

  const viewerRendering = await page.evaluate(async () => {
    const [interFaces, playfairFaces] = await Promise.all([
      document.fonts.load('400 16px Inter'),
      document.fonts.load('600 16px "Playfair Display"'),
    ]);
    await document.fonts.ready;

    return {
      background: getComputedStyle(document.body).backgroundColor,
      bodyFont: getComputedStyle(document.body).fontFamily,
      headingFont: getComputedStyle(document.querySelector('h1')).fontFamily,
      interLoaded: interFaces.some((font) => font.status === 'loaded'),
      playfairLoaded: playfairFaces.some((font) => font.status === 'loaded'),
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
  });
  expect(viewerRendering.background).toBe('rgb(2, 8, 20)');
  expect(viewerRendering.bodyFont).toContain('Inter');
  expect(viewerRendering.headingFont).toContain('Playfair Display');
  expect(viewerRendering.interLoaded).toBe(true);
  expect(viewerRendering.playfairLoaded).toBe(true);
  expect(viewerRendering.scrollWidth).toBeLessThanOrEqual(viewerRendering.clientWidth + 1);

  await page.screenshot({
    path: evidencePath('screenshots', `${testInfo.project.name}-mobile-lead-sheet.png`),
    fullPage: true,
  });
});

test('WCAG A/AA accessibility regressions are blocked', async ({page}, testInfo) => {
  await page.goto('/', {waitUntil: 'networkidle'});

  await page.keyboard.press('Tab');
  await expect(page.locator('.skip-link')).toBeFocused();

  await page.addScriptTag({path: axePath});
  const results = await page.evaluate(async () => window.axe.run(document, {
    runOnly: {
      type: 'tag',
      values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
    },
  }));

  writeFileSync(
    evidencePath('accessibility', `${testInfo.project.name}-axe.json`),
    JSON.stringify(results, null, 2),
  );

  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
});

test('feature article preserves all 13 chapters and the expanded desktop reading measure', async ({page}, testInfo) => {
  await page.goto('/', {waitUntil: 'networkidle'});
  await page.evaluate(() => document.fonts?.ready);

  const initial = page.viewportSize();
  const viewports = [initial];
  // Exercise the fluid-width transition and full desktop cap once; the
  // representative viewport is still validated in every browser project.
  if (testInfo.project.name === 'chromium-desktop-1440') {
    viewports.push(
      {width: 768, height: 1024},
      {width: 889, height: 900},
      {width: 890, height: 900},
      {width: 891, height: 900},
      {width: 1024, height: 768},
      {width: 1262, height: 900},
      {width: 1280, height: 900},
      {width: 1792, height: 900},
      {width: 390, height: 844},
    );
  }
  const evidence = [];
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    const state = await page.evaluate(() => {
      const container = document.querySelector('#article .article-container');
      const body = container.querySelector('.article-body');
      const narration = body.querySelector('.ast-narration');
      const frame = container.getBoundingClientRect();
      const frameStyle = getComputedStyle(container);
      const contentLeft = frame.left + parseFloat(frameStyle.paddingLeft);
      const contentRight = frame.right - parseFloat(frameStyle.paddingRight);
      const bodyRect = body.getBoundingClientRect();
      const narrationRect = narration.getBoundingClientRect();
      const chapterRects = [...body.querySelectorAll(':scope > .article-chapter')].map(el => {
        const rect = el.getBoundingClientRect();
        return {left: rect.left, right: rect.right, width: rect.width};
      });
      const paragraphRects = [...body.querySelectorAll(':scope > p')].map(el => {
        const rect = el.getBoundingClientRect();
        return {left: rect.left, right: rect.right};
      });
      return {
        viewportWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        contentLeft, contentRight,
        article: {left: bodyRect.left, right: bodyRect.right, width: bodyRect.width},
        narration: {left: narrationRect.left, right: narrationRect.right, width: narrationRect.width},
        chapterRects, paragraphRects,
        chapterCount: chapterRects.length,
        fontFamily: getComputedStyle(body).fontFamily,
        fontSize: parseFloat(getComputedStyle(body).fontSize),
      };
    });
    const available = state.contentRight - state.contentLeft;
    const expected = Math.min(available, Math.max(680, state.viewportWidth - 210));
    const expectedNarration = Math.min(680, available);
    expect(state.chapterCount, 'all 13 chapters must remain present').toBe(13);
    expect(state.paragraphRects.length, 'chapter prose must remain present').toBeGreaterThan(13);
    expect(Math.abs(state.article.width - expected), 'article must use the approved fluid measure').toBeLessThanOrEqual(1);
    expect(Math.abs(state.article.left + state.article.right - state.contentLeft - state.contentRight), 'article must remain centered within the existing editorial frame').toBeLessThanOrEqual(1);
    for (const rect of [...state.chapterRects, ...state.paragraphRects]) {
      expect(Math.abs(rect.left - state.article.left), 'chapter heading and prose share left alignment').toBeLessThanOrEqual(1);
      expect(Math.abs(rect.right - state.article.right), 'chapter heading and prose share right alignment').toBeLessThanOrEqual(1);
    }
    expect(Math.abs(state.narration.width - expectedNarration), 'narration utility retains prior width').toBeLessThanOrEqual(1);
    expect(Math.abs(state.narration.left + state.narration.right - state.contentLeft - state.contentRight), 'narration utility remains centered').toBeLessThanOrEqual(1);
    expect(state.fontFamily).toContain('Playfair Display');
    expect(Math.abs(state.fontSize - (viewport.width <= 768 ? 17.6 : 18.88))).toBeLessThanOrEqual(0.1);
    expect(state.scrollWidth).toBeLessThanOrEqual(state.clientWidth + 1);
    evidence.push({viewport, ...state});
    if (viewport === initial || [1024, 1792].includes(viewport.width)) {
      await page.evaluate(() => {
        const chapter = document.querySelector('#article .article-chapter');
        window.scrollTo({top: chapter.getBoundingClientRect().top + window.scrollY - 36, behavior: 'instant'});
      });
      await page.screenshot({
        path: evidencePath('screenshots', `${testInfo.project.name}-article-${viewport.width}x${viewport.height}.png`),
        fullPage: false,
        animations: 'disabled',
      });
    }
  }
  writeFileSync(
    evidencePath('article-geometry', `${testInfo.project.name}.json`),
    JSON.stringify(evidence, null, 2),
  );
});
