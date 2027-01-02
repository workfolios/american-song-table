import {test, expect} from '@playwright/test';
import {createHash} from 'node:crypto';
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
  const stylesheetUrl = stylesheetUrls.find((url) => new URL(url).origin === pageOrigin && new URL(url).pathname.includes('/assets/index-'));
  expect(stylesheetUrl, 'The main same-origin production stylesheet should be linked').toBeTruthy();

  const stylesheetResponse = await request.get(stylesheetUrl);
  expect(stylesheetResponse.status()).toBe(200);
  expect(stylesheetResponse.headers()['content-type'] ?? '').toContain('text/css');
  const stylesheetText = await stylesheetResponse.text();
  expect(stylesheetText).toMatch(/--color-page-bg:\s*#040814/i);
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

  expect(rendering.bodyBackground).toBe('rgb(4, 8, 20)');
  expect(rendering.bodyColor).toBe('rgb(255, 255, 255)');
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

  const narration = page.locator('.ast-narration');
  await expectImageLoaded(narration.locator('img'));
  await narration.screenshot({path: evidencePath('screenshots', `${projectName}-narration.png`)});
  await page.locator('.ast-quick-access').screenshot({path: evidencePath('screenshots', `${projectName}-quick-access.png`)});
  const mediaSection = page.locator('.ast-media');
  for (const img of await mediaSection.locator('img').all()) await expectImageLoaded(img);
  await mediaSection.scrollIntoViewIfNeeded();
  await mediaSection.screenshot({path: evidencePath('screenshots', `${projectName}-media.png`)});

  await page.locator('.footer-inquiry-link').click();
  await expect(page.getByRole('dialog', {name:'Archive Inquiry'})).toBeVisible();
  await page.screenshot({path: evidencePath('screenshots', `${projectName}-inquiry-modal.png`)});
  await page.keyboard.press('Escape');
  await expect(page.locator('#contact')).not.toBeVisible();
});

test('publication downloads and mobile lead-sheet viewer are available', async ({page, request}, testInfo) => {
  await page.goto('/', {waitUntil: 'domcontentloaded'});

  const pdfHref = await page.getByRole('link', {name: 'Download PDF for Desktop-Viewing'}).getAttribute('href');
  const zipHref = await page.getByRole('link', {name: 'Download Complete JPG Set for Mobile/Tablet Viewing'}).getAttribute('href');

  expect(pdfHref).toBeTruthy();
  expect(zipHref).toBeTruthy();

  await expectResource(request, new URL(pdfHref, page.url()).toString(), 'application/pdf', 100_000);
  await expectResource(
    request,
    new URL(zipHref, page.url()).toString(),
    ['application/zip', 'application/octet-stream', 'application/x-zip-compressed'],
    100_000,
  );

  const sheets = page.locator('.score-grid a');
  await expect(sheets).toHaveCount(6);
  for (let n = 1; n <= 6; n++) {
    const sheet = sheets.nth(n - 1);
    expect((await sheet.locator('img').getAttribute('src')).endsWith('guitar-tab-' + n + '.webp')).toBe(true);
    await expectImageLoaded(sheet.locator('img'));
    await expectResource(request, new URL(await sheet.getAttribute('href'), page.url()).href, 'image/jpeg', 100_000);
  }
  await sheets.first().focus();
  await page.keyboard.press('Enter');
  const reader = page.locator('#score-reader');
  await expect(reader).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(reader.locator('a')).toHaveAttribute('href', /guitar-tab-2\.jpg$/);
  await reader.locator('[data-zoom]').click();
  await expect(reader.locator('[data-zoom]')).toHaveAttribute('aria-pressed','true');
  await page.keyboard.press('Escape');
  await expect(reader).not.toBeVisible();
  await expect(sheets.first()).toBeFocused();

  await page.goto('/mobile-lead-sheet/', {waitUntil: 'networkidle'});
  await expect(page).toHaveTitle(/Mobile Lead Sheet/i);
  await expect(page.locator('main#lead-sheet-pages')).toBeVisible();
  await expect(page.getByRole('heading', {name: 'Lyric Lead Sheet / Acoustic Guitar TAB'})).toBeVisible();

  const viewerImages = page.locator('main img');
  await expect(viewerImages).toHaveCount(6);
  for (let index = 0; index < 6; index += 1) {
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
  expect(viewerRendering.background).toBe('rgb(4, 8, 20)');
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

  // Audit the closed page and the opened modal separately.
  await page.addScriptTag({path: axePath});
  const closed = await page.evaluate(async () => window.axe.run(document, {
    runOnly: {type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}
  }));
  expect(closed.violations, JSON.stringify(closed.violations, null, 2)).toEqual([]);
  await page.locator('.footer-inquiry-link').click();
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

test('feature article preserves all 13 chapters and aligns prose with the shared editorial frame', async ({page}, testInfo) => {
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
      {width: 1920, height: 1080},
      {width: 320, height: 800},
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
      const headingRects = [...body.querySelectorAll(':scope > .article-chapter .chapter-title')].map(el => {
        const rect = el.getBoundingClientRect();
        return {left: rect.left, right: rect.right};
      });
      const ruleRects = [...body.querySelectorAll(':scope > .article-chapter .chapter-rule')].map(el => {
        const rect = el.getBoundingClientRect();
        return {left: rect.left, width: rect.width};
      });
      const paragraphRects = [...body.querySelectorAll(':scope > p')].map(el => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {left: rect.left, right: rect.right, width: rect.width,
          fontSize: parseFloat(style.fontSize), lineHeight: parseFloat(style.lineHeight),
          overflow: Math.max(0, el.scrollWidth - el.clientWidth)};
      });
      const proseAndHeadings = [...body.querySelectorAll(':scope > .article-chapter .chapter-title, :scope > p')]
        .map(el => el.textContent.replace(/\s+/g, ' ').trim());
      return {
        viewportWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        contentLeft, contentRight,
        article: {left: bodyRect.left, right: bodyRect.right, width: bodyRect.width},
        narration: {left: narrationRect.left, right: narrationRect.right, width: narrationRect.width},
        chapterRects, headingRects, ruleRects, paragraphRects, proseAndHeadings,
        chapterCount: chapterRects.length,
        fontFamily: getComputedStyle(body).fontFamily,
        fontSize: parseFloat(getComputedStyle(body).fontSize),
        lineHeight: parseFloat(getComputedStyle(body).lineHeight),
        posterWidths: [...document.querySelectorAll('.ast-video-poster')].map(el => el.getBoundingClientRect().width),
        previewWidths: [...document.querySelectorAll('.ast-album-art,.ast-print-preview')].map(el => el.getBoundingClientRect().width),
      };
    });
    const available = state.contentRight - state.contentLeft;
    const w = state.viewportWidth;
    const expectedNarration = w < 1024 ? Math.min(available, Math.max(680, w - 210))
      : Math.min(1.125*w - 338, .5*w + 460, .1875*w + 910, 1240);
    const expected = expectedNarration;
    const targets = {320:272, 390:342, 768:680, 1024:814, 1280:1100, 1440:1180, 1792:1240, 1920:1240};
    if (targets[w]) {
      expect(Math.abs(state.article.width - targets[w]), 'article matches the approved viewport target').toBeLessThanOrEqual(1);
    }
    if (targets[w] && w >= 1024) {
      for (const selector of ['.ast-media__container > .ast-issue-width', '#lead-sheet', '.issue-footer .footer-container']) {
        const box = await page.locator(selector).boundingBox();
        expect(Math.abs(box.width - targets[w])).toBeLessThanOrEqual(1);
        expect(Math.abs(box.x - (state.clientWidth - targets[w])/2)).toBeLessThanOrEqual(1);
      }
    }
    expect(state.chapterCount, 'all 13 chapters must remain present').toBe(13);
    expect(state.paragraphRects.length, 'all 24 prose paragraphs must remain present').toBe(24);
    expect(state.headingRects).toHaveLength(13);
    expect(state.ruleRects).toHaveLength(13);
    expect(createHash('sha256').update(JSON.stringify(state.proseAndHeadings)).digest('hex'),
      'approved R04 chapter headings and prose remain unchanged').toBe('d7c78d99a92695cf14d00fe2f52a6be24dbd13f3d3f75de440069ed568adb564');
    expect(state.lineHeight).toBeCloseTo(state.fontSize * 1.8, 1);
    const pairWidth = w < 890 ? expectedNarration : (expectedNarration - 24) / 2;
    const expectedPreview = w <= 480 ? 82 : w < 890 ? 105 : w < 1024 ? 116 : Math.max(116, Math.min(140, .03125*w + 84));
    expect(state.posterWidths).toHaveLength(3);
    // Two album covers remain thumbnail previews.
    expect(state.previewWidths).toHaveLength(2);
    const sheets = await page.locator('.score-grid img').evaluateAll(images =>
      images.map(img => { const {x, y, width, height} = img.getBoundingClientRect(); return {x,y,width,height}; }));
    expect(sheets).toHaveLength(6);
    const columns = w >= 1024 ? 3 : w >= 768 ? 2 : 1;
    for (const [i, sheet] of sheets.entries()) {
      expect(sheet.width).toBeGreaterThan(0);
      expect(sheet.width / sheet.height).toBeCloseTo(2550 / 3300, 2);
      expect(sheet.x).toBeCloseTo(sheets[i % columns].x, 0);
      if (i % columns) {
        expect(sheet.x).toBeGreaterThan(sheets[i-1].x);
        expect(sheet.y).toBeCloseTo(sheets[i-1].y, 0);
      } else if (i) expect(sheet.y).toBeGreaterThan(sheets[i-1].y);
    }
    expect(state.posterWidths[0]).toBeGreaterThanOrEqual(expectedNarration - 49);
    for (const width of state.posterWidths.slice(1)) expect(Math.abs(width - pairWidth)).toBeLessThanOrEqual(1);
    for (const width of state.previewWidths) expect(Math.abs(width - expectedPreview)).toBeLessThanOrEqual(1);
    expect(Math.abs(state.article.width - expected), 'article must use the approved fluid measure').toBeLessThanOrEqual(1);
    expect(Math.abs(state.article.left + state.article.right - state.contentLeft - state.contentRight), 'article must remain centered within the existing editorial frame').toBeLessThanOrEqual(1);
    if (w >= 1024) {
      expect(Math.abs(state.article.left - state.contentLeft), 'article starts on the shared desktop frame').toBeLessThanOrEqual(1);
      expect(Math.abs(state.article.right - state.contentRight), 'article ends on the shared desktop frame').toBeLessThanOrEqual(1);
      expect(Math.abs(state.article.left - state.narration.left), 'article and narration left edges align').toBeLessThanOrEqual(1);
      expect(Math.abs(state.article.right - state.narration.right), 'article and narration right edges align').toBeLessThanOrEqual(1);
    }
    for (const rect of [...state.chapterRects, ...state.headingRects, ...state.paragraphRects]) {
      expect(Math.abs(rect.left - state.article.left), 'chapter heading and prose share left alignment').toBeLessThanOrEqual(1);
      expect(Math.abs(rect.right - state.article.right), 'chapter heading and prose share right alignment').toBeLessThanOrEqual(1);
    }
    for (const rect of state.ruleRects) {
      expect(Math.abs(rect.left - state.article.left), 'copper chapter rule starts on the article edge').toBeLessThanOrEqual(1);
      expect(Math.abs(rect.width - 50), 'preserve the established copper rule length').toBeLessThanOrEqual(1);
    }
    const expectedProseSize = w < 1024 ? state.fontSize : Math.max(18.88, Math.min(22, .0065*w + 12.224));
    for (const rect of state.paragraphRects) {
      expect(Math.abs(rect.width - expected), 'all prose fills the article frame').toBeLessThanOrEqual(1);
      expect(Math.abs(rect.fontSize - expectedProseSize), 'desktop-only prose calibration').toBeLessThanOrEqual(.1);
      expect(Math.abs(rect.lineHeight - rect.fontSize * 1.8), 'preserve 1.8 leading').toBeLessThanOrEqual(.1);
      expect(rect.overflow, 'no clipped prose').toBeLessThanOrEqual(1);
    }
    expect(Math.abs(state.narration.width - expectedNarration), 'narration uses the multimedia frame').toBeLessThanOrEqual(1);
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


test('R01 quick access, media routes, image proportions, responsive composition and inquiry contract', async ({page, request}, testInfo) => {
  const unexpectedYouTube = [];
  page.on('request', r => {
    if (/https:\/\/(?:[^/]+\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be)\//.test(r.url())) unexpectedYouTube.push(r.url());
  });
  await page.goto('/', {waitUntil: 'networkidle'});
  const navigation = page.getByRole('navigation', {name: 'Explore the issue'});
  await expect(navigation.getByRole('link')).toHaveText(['Summer 2026 Issue Archive','Cover Story','Video','Lyric Lead Sheet']);
  expect(await navigation.locator('a').evaluateAll(a=>a.map(x=>x.hash))).toEqual(['#masthead','#feature-story','#video','#lead-sheet']);
  await expect(page.locator('#feature-story')).toHaveText('Cover Story — “Half Smile Grace”');
  await expect(page.locator('.story-credit time')).toHaveText('July 25, 2026');
  await expect(page.locator('#feature-story + .ast-watch-feature + .story-title + .ast-listen-feature audio')).toHaveCount(1);
  await expect(page.locator('.story-title h3')).toHaveText('Half Smile Grace');
  const hierarchy = await page.evaluate(() => {
    const size = s => parseFloat(getComputedStyle(document.querySelector(s)).fontSize);
    return [...document.querySelectorAll('.issue-heading')].every(h => parseFloat(getComputedStyle(h).fontSize) > size('.story-title h3'))
      && size('.story-title h3') > size('.chapter-title');
  });
  expect(hierarchy).toBe(true);
  for (const plate of await page.locator('.ast-watch-feature,.ast-listen-feature,.ast-media__recording,.film-pair > div,.score-actions a').all())
    await expect(plate).toHaveCSS('background-color','rgb(184, 91, 82)');
  await expect(page.locator('.ast-companions, .ast-print-preview')).toHaveCount(0);
  for (const link of await navigation.getByRole('link').all()) {
    await link.click();
    const href = await link.getAttribute('href');
    expect(new URL(page.url()).hash).toBe(href);
    await expect(page.locator(href)).toHaveCount(1);
    // Round numerical noise below hundredths of one CSS pixel; retain the 44px target.
    expect(Math.round((await link.boundingBox()).height*100)/100).toBeGreaterThanOrEqual(44);
    expect(await link.evaluate(el => parseFloat(getComputedStyle(el).minHeight))).toBeGreaterThanOrEqual(44);
  }
  const posters = page.locator('.ast-video-poster');
  await expect(posters).toHaveCount(3);
  const links = ['https://youtu.be/SerJqrgbstM', 'https://youtu.be/wjq-DVO3atk', 'https://youtu.be/SerJqrgbstM'];
  for (let i = 0; i < links.length; i++) {
    await expect(posters.nth(i)).toHaveAttribute('href', links[i]);
    await expect(posters.nth(i)).toHaveAttribute('target', '_blank');
    await expect(posters.nth(i)).toHaveAttribute('rel', 'noopener noreferrer');
    const img = posters.nth(i).locator('img');
    await expectImageLoaded(img);
    const ratio = await img.evaluate(el => el.naturalWidth / el.naturalHeight);
    expect(Math.abs(ratio - 16 / 9)).toBeLessThan(0.01);
  }
  expect(await page.locator('a[href="https://youtu.be/CuAUZVwVzBg"]').count()).toBe(1);
  expect(await page.locator('a[href="https://youtu.be/w8cLG5aCjBs"]').count()).toBe(1);
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(unexpectedYouTube).toEqual([]);
  await expect(page.locator('audio[controls]')).toHaveCount(3);
  await expect(page.locator('audio[autoplay], video[autoplay]')).toHaveCount(0);
  const downloads = [
    'assets/media/audio/american-song-table-summer-2026-issue-article-narration.mp3',
    'assets/media/audio/the-room-beside-you.mp3',
    'assets/media/audio/the-room-beside-you-still-starlight-version.mp3',
    'assets/media/video/the-room-beside-you-still-starlight-version-lake-byron-visualization.mp4',
  ];
  for (const href of downloads) await expect(page.locator(`a[download][href="${href}"]`)).toHaveCount(1);
  if (testInfo.project.name === 'chromium-desktop-1440') {
    await expectResource(request, new URL(downloads[3], page.url()).toString(), ['video/mp4', 'application/octet-stream'], 60_000_000);
  }
  const layout = await page.evaluate(() => {
    const rect = sel => document.querySelector(sel).getBoundingClientRect();
    const n = rect('.ast-narration'), m = rect('.ast-media__container > .ast-issue-width');
    const watch = rect('.ast-watch-feature'), listen = rect('.ast-listen-feature');
    const original = rect('.ast-recording-header'), starlight = rect('.ast-media__recording:nth-child(2) .ast-recording-header');
    return {width: window.innerWidth, mediaAligned: Math.abs(n.left - m.left) <= 1 && Math.abs(n.width - m.width) <= 1,
      watchLeft: watch.left, listenLeft: listen.left, watchBottom: watch.bottom, listenTop: listen.top,
      originalLeft: original.left, starlightLeft: starlight.left, originalTop: original.top, starlightTop: starlight.top,
      scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth};
  });
  expect(layout.mediaAligned).toBe(true);
  if (layout.width >= 890) {
    expect(layout.listenTop).toBeGreaterThan(layout.watchBottom);
    expect(layout.starlightLeft).toBeGreaterThan(layout.originalLeft);
    expect(Math.abs(layout.originalTop - layout.starlightTop)).toBeLessThanOrEqual(1);
  } else {
    expect(layout.listenTop).toBeGreaterThan(layout.watchBottom);
    expect(layout.starlightTop).toBeGreaterThan(layout.originalTop);
  }
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
  const inquiry = page.locator('#contact');
  await expect(inquiry).not.toBeVisible();
  await page.locator('.footer-inquiry-link').click();
  await expect(inquiry).toBeVisible();
  await expect(page.locator('#contact-org')).toBeVisible();
  await expect(page.locator('#contact-org')).not.toHaveAttribute('required', '');
  await expect(page.locator('#contact-type')).toHaveValue('');
  expect(await page.locator('#contact-type').evaluate(el => el.checkValidity())).toBe(false);
  await expect(page.locator('#contact-form')).toHaveAttribute('action', 'https://formspree.io/f/mrenokqv');
  await page.locator('#contact-type').selectOption('General Inquiry');
  expect(await page.locator('#contact-type').evaluate(el => el.checkValidity())).toBe(true);
});

test('R03 shared editorial footer preserves the brand geometry, aligned layout and archive navigation', async ({page, request}, testInfo) => {
  await page.emulateMedia({reducedMotion: 'reduce'});
  const externalRequests = [];
  page.on('request', r => {
    if (/formspree\.io|youtube\.com|youtu\.be/.test(r.url())) externalRequests.push(r.url());
  });
  await page.goto('/', {waitUntil: 'networkidle'});
  await page.evaluate(() => document.fonts.ready);
  const footer = page.locator('footer.issue-footer');
  await expect(footer).toHaveCount(1);
  const mark = footer.locator('.footer-mark');
  await expectImageLoaded(mark);
  await expect(mark).toHaveAttribute('src', 'assets/images/editorial/american-song-table-footer-mark-ivory.svg');
  // SVG intrinsic size differs by engine (WebKit may report CSS-rendered size).
  // Check valid intrinsic geometry, the exact asset digest, and actual rendered dimensions.
  expect(await mark.evaluate(el => el.naturalWidth / el.naturalHeight)).toBe(1);
  if (testInfo.project.name === 'chromium-desktop-1440') {
    const asset = await request.get(new URL(await mark.getAttribute('src'), page.url()).href);
    expect(asset.status()).toBe(200);
    expect(asset.headers()['content-type']).toContain('image/svg+xml');
    expect(createHash('sha256').update(await asset.body()).digest('hex')).toBe('9720b9682337d08fe3880be084f6af4338e575bd7036fd6f391b8a1f6cfe2aae');
    for (const [name, hash] of [
      ['american-song-table-youtube-profile.png','e3ac9267495a4122a078749bacdc855a194a8c246cd1aa0d1008ba931e255443'],
      ['american-song-table-footer-mark-circle.svg','23123923ade3d77de0cacd009bda9f05d91622e678408e616baafe7d36f18929']
    ]) {
      const response = await request.get(new URL('assets/images/editorial/'+name, page.url()).href);
      expect(response.status()).toBe(200);
      expect(createHash('sha256').update(await response.body()).digest('hex')).toBe(hash);
    }
  }
  const dedication = footer.locator('.footer-dedication em');
  await expect(dedication).toHaveText('Dedicated to exploring and preserving the human stories and cultural memories carried through song');
  expect(await dedication.evaluate(el => getComputedStyle(el).fontStyle)).toBe('italic');
  await expect(footer.locator('.footer-archive-heading')).toHaveText('Archived Issue Index');
  await expect(footer.locator('.footer-issue-season')).toHaveText('Summer 2026 -');
  await expect(footer.locator('.footer-issue-story')).toHaveText('Feature Cover Story: Half Smile Grace');
  await expect(footer.locator('.footer-issue-story em')).toHaveText('Cover Story — “Half Smile Grace”');
  await expect(footer.locator('.footer-copyright')).toHaveText('© 2026 American Song Table. All rights reserved.');
  await expect(page.locator('#room-beside-you-copyright')).toHaveText('© 2026 Brian Curr. All Rights Reserved.');
  await expect(footer).not.toContainText('Madison Ave');
  await expect(footer).not.toContainText('Fall 2026');
  await expect(footer.getByRole('link')).toHaveCount(4);
  await expect(page.locator('.contact-section, .ast-inquiry')).toHaveCount(0);
  await expect(page.getByRole('link', {name:'Archive Inquiry',exact:true})).toHaveCount(1);
  const issueLink = footer.locator('.footer-issue-link');
  const inquiryLink = footer.locator('.footer-inquiry-link');
  const channel = footer.getByRole('link', {name: 'YouTube Channel (opens in a new tab)', exact: true});
  const back = footer.getByRole('link', {name: 'Back to top', exact: true});
  await expect(issueLink).toHaveAttribute('href', '#feature-story');
  await expect(inquiryLink).toHaveAttribute('href', '#contact');
  await expect(channel).toHaveAttribute('href', 'https://www.youtube.com/@american-song-table');
  await expect(channel).toHaveAttribute('target', '_blank');
  await expect(channel).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(back).toHaveAttribute('href', '#masthead');
  for (const id of ['#feature-story', '#contact', '#masthead']) await expect(page.locator(id)).toHaveCount(1);

  const initial = page.viewportSize();
  const viewports = [initial];
  if (testInfo.project.name === 'chromium-desktop-1440') {
    viewports.push({width:320,height:800}, {width:359,height:800}, {width:360,height:800},
      {width:889,height:900}, {width:890,height:900}, {width:1023,height:768}, {width:1024,height:768});
  }
  const measurements = [];
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => document.fonts.ready);
    const geometry = await footer.evaluate(root => {
      const rect = el => {
        const r = el.getBoundingClientRect();
        return {left:r.left, right:r.right, top:r.top, bottom:r.bottom, width:r.width,height:r.height};
      };
      const find = s => root.querySelector(s);
      const logo = find('.footer-mark');
      const elements = [...root.querySelectorAll('.footer-imprint, .footer-mark, .footer-dedication, .footer-archive, .footer-archive-heading, .footer-issue-copy, .footer-issue-story, .footer-copyright, .footer-utility-links, a')];
      return {width:innerWidth,
        docWidth:document.documentElement.clientWidth, docScrollWidth:document.documentElement.scrollWidth,
        root:rect(root), container:rect(find('.footer-container')), media:rect(document.querySelector('.ast-media .ast-issue-width')), sheet:rect(document.querySelector('#lead-sheet')), imprint:rect(find('.footer-imprint')), archive:rect(find('.footer-archive')),
        mark:rect(logo), dedication:rect(find('.footer-dedication')),
        headingSize:parseFloat(getComputedStyle(find('.footer-archive-heading')).fontSize),
        issueSize:parseFloat(getComputedStyle(find('.footer-issue-season')).fontSize),
        active: [...root.querySelectorAll('a')].map(rect), bounded:elements.map(rect),
        radius:getComputedStyle(logo).borderRadius,
        pageColor:getComputedStyle(document.body).backgroundColor,footerColor:getComputedStyle(root).backgroundColor,
        desktopColumns:getComputedStyle(find('.footer-main')).gridTemplateColumns};
    });
    expect(geometry.docScrollWidth).toBeLessThanOrEqual(geometry.docWidth+1);
    expect(geometry.footerColor).toBe(geometry.pageColor);
    expect(geometry.radius).toBe('0px');
    expect(Math.abs(geometry.container.left-geometry.media.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.container.right-geometry.media.right)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.container.left-geometry.sheet.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.container.right-geometry.sheet.right)).toBeLessThanOrEqual(1);
    expect(geometry.root.top-geometry.sheet.bottom).toBeLessThanOrEqual(45);
    expect(Math.abs(geometry.mark.width-geometry.mark.height)).toBeLessThanOrEqual(1);
    expect(geometry.headingSize).toBeGreaterThan(geometry.issueSize);
    for (const r of geometry.active) expect(Math.round(r.height*100)/100).toBeGreaterThanOrEqual(44);
    for (const r of geometry.bounded) {
      expect(r.left).toBeGreaterThanOrEqual(geometry.root.left-1);
      expect(r.right).toBeLessThanOrEqual(geometry.root.right+1);
    }
    if (viewport.width>=1024) {
      expect(geometry.archive.left).toBeGreaterThanOrEqual(geometry.imprint.right-1);
      expect(geometry.mark.width).toBe(126);
    } else {
      expect(geometry.archive.top).toBeGreaterThanOrEqual(geometry.imprint.bottom-1);
      expect(geometry.mark.width).toBeLessThanOrEqual(84);
    }
    if (viewport.width>=360) expect(geometry.dedication.left).toBeGreaterThan(geometry.mark.right);
    measurements.push({viewport,...geometry});
    if (viewport===initial || [320,1024].includes(viewport.width)) {
      await page.evaluate(() => document.activeElement?.blur());
      await footer.scrollIntoViewIfNeeded();
      const prefix = `${testInfo.project.name}-r03-${viewport.width}`;
      await footer.screenshot({path:evidencePath('screenshots', prefix+'-option-B.png'), animations:'disabled'});
      await page.evaluate(() => window.scrollTo(0,document.documentElement.scrollHeight));
      await page.screenshot({path:evidencePath('screenshots', prefix+'-closure.png'), animations:'disabled'});
      await mark.evaluate(el => {el.src='assets/images/editorial/american-song-table-footer-mark-circle.svg';});
      await expectImageLoaded(mark);
      await footer.screenshot({path:evidencePath('screenshots', prefix+'-option-A.png'), animations:'disabled'});
      await mark.evaluate(el => {el.src='assets/images/editorial/american-song-table-footer-mark-ivory.svg';});
      await expectImageLoaded(mark);
      if (viewport.width===320 || viewport.width===1024) {
        await inquiryLink.click();
        await expect(page.locator('#contact')).toBeVisible();
        await page.screenshot({path:evidencePath('screenshots', prefix+'-modal.png')});
        const dialogGeometry = await page.locator('#contact').evaluate(el => {
          const r=el.getBoundingClientRect(); return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth};
        });
        expect(dialogGeometry.left).toBeGreaterThanOrEqual(0);
        expect(dialogGeometry.right).toBeLessThanOrEqual(viewport.width+1);
        expect(dialogGeometry.top).toBeGreaterThanOrEqual(0);
        expect(dialogGeometry.bottom).toBeLessThanOrEqual(viewport.height+1);
        expect(dialogGeometry.scrollWidth).toBeLessThanOrEqual(dialogGeometry.clientWidth+1);
        await page.locator('#contact-submit-btn').scrollIntoViewIfNeeded();
        await expect(page.locator('#contact-submit-btn')).toBeInViewport();
        await page.keyboard.press('Escape');
        await expect(page.locator('#contact')).not.toBeVisible();
      }
    }
  }
  await page.setViewportSize(initial);
  writeFileSync(evidencePath('footer-geometry', `${testInfo.project.name}.json`), JSON.stringify(measurements,null,2));

  // All four links are real, keyboard-reachable anchors. No external navigation or form submission is triggered here.
  await issueLink.focus();
  await page.keyboard.press('Tab');
  await expect(inquiryLink).toBeFocused();
  expect(await inquiryLink.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe('none');
  await page.keyboard.press('Tab');
  await expect(channel).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(back).toBeFocused();

  await issueLink.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => new URL(page.url()).hash).toBe('#feature-story');
  await expect.poll(() => page.locator('#feature-story').evaluate(el => {
    const r=el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight;
  })).toBe(true);

  const inquiry = page.locator('#contact');
  await expect(inquiry).not.toHaveAttribute('open', '');
  await inquiryLink.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => new URL(page.url()).hash).toBe('#contact');
  await expect(inquiry).toHaveAttribute('open','');
  await expect(inquiry.locator('#contact-title')).toBeFocused();
  await expect(page.locator('#contact-form')).toBeVisible();
  await expect(page.locator('#contact-form')).toHaveAttribute('action', 'https://formspree.io/f/mrenokqv');
  await expect(page.locator('#contact-type')).toHaveValue('');
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#contact-submit-btn')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button',{name:'Close archive inquiry'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(inquiry).not.toBeVisible();
  await expect(inquiryLink).toBeFocused();
  expect(externalRequests).toEqual([]);

  await back.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => new URL(page.url()).hash).toBe('#masthead');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThanOrEqual(2);
  expect(externalRequests).toEqual([]);
});


test('R03 inquiry preserves the endpoint, controls focus, validates and handles submission states without live messages', async ({page}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-desktop-1440', 'Submission-state simulation once; navigation and accessibility are covered in all projects');
  const endpoint = 'https://formspree.io/f/mrenokqv';
  let calls = 0;
  let outcome = 'failure';
  let releaseResponse;
  await page.route(endpoint, async route => {
    calls++;
    expect(route.request().method()).toBe('POST');
    const body=route.request().postData();
    for (const [name,value] of [['name','QA Only'],['email','qa@example.invalid'],['organization','QA'],['archived_issue','Summer 2026'],['type','General Inquiry'],['message','Intercepted test only']]) {
      expect(body).toContain('name="'+name+'"');
      expect(body).toContain(value);
    }
    if (outcome==='network') return route.abort('failed');
    if (outcome==='success') {
      await new Promise(resolve => {releaseResponse=resolve;});
      return route.fulfill({status:200, contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:'{"ok":true}'});
    }
    return route.fulfill({status:422, contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:'{"errors":[{"message":"Simulated validation error"}]}'});
  });
  await page.goto('/', {waitUntil:'networkidle'});
  await page.locator('.footer-inquiry-link').click();
  const dialog=page.locator('#contact');
  const submit=dialog.locator('#contact-submit-btn');
  const status=dialog.locator('#contact-status');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#contact-issue')).toHaveValue('Summer 2026');
  await expect(dialog.locator('#contact-issue option')).toHaveCount(1);
  await submit.click();
  await expect(status).toContainText('required fields');
  expect(calls).toBe(0);
  await dialog.locator('#contact-name').fill('QA Only');
  await dialog.locator('#contact-email').fill('invalid-email');
  await dialog.locator('#contact-org').fill('QA');
  await dialog.locator('#contact-type').selectOption('General Inquiry');
  await dialog.locator('#contact-msg').fill('Intercepted test only');
  await submit.click();
  expect(calls).toBe(0);
  await dialog.locator('#contact-email').fill('qa@example.invalid');
  await submit.click();
  await expect(status).toContainText('Simulated validation error');
  await expect(dialog.locator('#contact-msg')).toHaveValue('Intercepted test only');
  outcome='network';
  await submit.click();
  await expect(status).toContainText('Network error');
  await expect(dialog.locator('#contact-name')).toHaveValue('QA Only');
  outcome='success';
  await submit.click();
  await expect(submit).toBeDisabled();
  await expect(status).toContainText('Sending your inquiry');
  await dialog.locator('#contact-form').evaluate(el => el.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  await expect.poll(() => !!releaseResponse).toBe(true);
  expect(calls).toBe(3);
  releaseResponse();
  await expect(status).toContainText('submitted successfully');
  await expect(dialog.locator('#contact-name')).toHaveValue('');
  await expect(dialog.locator('#contact-msg')).toHaveValue('');
  await expect(submit).toBeEnabled();
  await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator('.footer-inquiry-link')).toBeFocused();
  await page.goto('/#contact', {waitUntil:'networkidle'});
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  expect(calls).toBe(3);
});

test('three inline video launchers use the correct embed and restore previous artwork', async ({page}) => {
  await page.route('https://www.youtube.com/embed/**', route => route.fulfill({contentType:'text/html',body:'<title>Player fixture</title>'}));
  await page.goto('/');
  for (const [selector,id] of [['[data-play]','SerJqrgbstM'],['.films [data-film="wjq-DVO3atk"]','wjq-DVO3atk'],['.films [data-film="SerJqrgbstM"]','SerJqrgbstM']]) {
    await page.locator(selector).click();
    const frame=page.locator('iframe');
    await expect(frame).toHaveCount(1);
    await expect(frame).toBeVisible();
    const url=new URL(await frame.getAttribute('src'));
    expect(url.origin).toBe('https://www.youtube.com');
    expect(url.pathname).toBe('/embed/'+id);
    expect(url.searchParams.get('autoplay')).toBe('1');
    await expect(page.locator('.ast-video-poster')).toHaveCount(2);
  }
});
