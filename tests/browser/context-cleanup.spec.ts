import { test, expect, type Locator, type Page } from '@playwright/test';

const note = [
  '# Start', '',
  ...Array.from({ length: 60 }, (_, i) => `Before ${i}: ${'Context sentence. '.repeat(34)}\n`),
  '$$E=mc^2\\tag{focus}$$', '',
  ...Array.from({ length: 60 }, (_, i) => `After ${i}: ${'Context sentence. '.repeat(34)}\n`),
  'END_OF_CONTEXT'
].join('\n');

async function prepare(page: Page, source = note) {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(source => {
    const { cm, replace, MarkdownRenderer } = window.lab;
    replace(0, cm.state.doc.length, `See @{focus}.\n\n${source}`);
    cm.dispatch({ selection: { anchor: 0 } }); cm.scrollDOM.scrollTop = 0;
    const original = MarkdownRenderer.render;
    const control: any = { entries: [], holdNext: false, blank: false };
    window.lab.contextCleanup = control;
    MarkdownRenderer.render = async function (...args: any[]) {
      const el: HTMLElement = args[2], component = args[4];
      if (!el.classList.contains('reflo-context-page')) return original.apply(this, args);
      const entry: any = { el, before: 0, late: 0, settled: false, resume: undefined };
      control.entries.push(entry);
      component.register(() => entry.before++);
      if (control.holdNext) {
        control.holdNext = false;
        await new Promise<void>(resolve => { entry.resume = resolve; });
      }
      // Obsidian renderers can register resource cleanup after async embed work.
      component.register(() => entry.late++);
      if (!control.blank) await original.apply(this, args);
      entry.settled = true;
    };
  }, source);
  await page.getByRole('button', { name: '（式 focus）', exact: true }).hover();
  const card = page.locator('.reflo-preview');
  await expect(card.locator('.reflo-preview-body mjx-container')).toHaveCount(1);
  await card.getByRole('button', { name: '固定此预览，留在旁边对照', exact: true }).click();
  return { card, reader: card.locator('.reflo-preview-context') };
}

async function expand(card: Locator) {
  await card.getByRole('button', { name: '展开上下文', exact: true }).click();
}

async function snapshot(page: Page) {
  return page.evaluate(() => window.lab.contextCleanup.entries.map((entry: any) => ({
    before: entry.before, late: entry.late, settled: entry.settled, connected: entry.el.isConnected,
    pending: Boolean(entry.resume) && !entry.settled
  })));
}

test('retired async pages clean late registrations without changing a reopened reader or surviving unload', async ({ page }) => {
  const { card, reader } = await prepare(page);
  await page.evaluate(() => {
    window.lab.savedContextTarget = document.querySelector('.reflo-preview-body');
    window.lab.contextCleanup.holdNext = true;
  });
  await expand(card);
  await expect.poll(async () => (await snapshot(page)).length).toBe(1);
  await expect(reader).toHaveAttribute('aria-busy', 'true');
  await card.getByRole('button', { name: '收起上下文', exact: true }).click();
  await expect(reader).toBeHidden();
  expect((await snapshot(page))[0].before).toBe(1);

  await page.evaluate(() => { window.lab.contextCleanup.holdNext = true; });
  await expand(card);
  await expect.poll(async () => (await snapshot(page)).length).toBe(2);
  await expect(reader).toHaveAttribute('aria-busy', 'true');
  await page.evaluate(() => window.lab.contextCleanup.entries[0].resume());
  await expect.poll(async () => (await snapshot(page))[0].settled).toBe(true);
  await expect(reader).toHaveAttribute('aria-busy', 'true');
  await expect(reader.locator('.reflo-context-page')).toHaveCount(0);
  await expect(reader.locator('.reflo-context-target .reflo-preview-body')).toHaveCount(1);
  expect(await page.evaluate(() => document.querySelector('.reflo-context-target .reflo-preview-body') === window.lab.savedContextTarget)).toBe(true);
  expect((await snapshot(page))[0]).toMatchObject({ before: 1, late: 1, connected: false });

  await page.evaluate(() => window.lab.contextCleanup.entries[1].resume());
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  await expect(reader.locator('.reflo-context-page').first()).toBeAttached();
  expect(await reader.locator('.reflo-context-page').count()).toBeLessThanOrEqual(7);
  await card.getByRole('button', { name: '收起上下文', exact: true }).click();
  for (const entry of await snapshot(page)) expect(entry).toMatchObject({ before: 1, late: 1, connected: false });

  await page.evaluate(() => { window.lab.contextCleanup.holdNext = true; });
  await expand(card);
  await expect.poll(async () => (await snapshot(page)).filter((entry: any) => entry.pending).length).toBe(1);
  await page.evaluate(() => { window.lab.plugin.onunload(); window.lab.plugin.unload(); });
  await expect(page.locator('.reflo-preview, .reflo-context-page')).toHaveCount(0);
  await page.evaluate(() => window.lab.contextCleanup.entries.find((entry: any) => entry.resume && !entry.settled).resume());
  await expect.poll(async () => (await snapshot(page)).every((entry: any) => entry.settled && entry.before === 1 && entry.late === 1 && !entry.connected)).toBe(true);
  await expect(page.locator('.reflo-preview, .reflo-context-page')).toHaveCount(0);
});

test('scroll trimming releases each retired page once and close releases the remaining pages', async ({ page }) => {
  const { card, reader } = await prepare(page);
  await expand(card);
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  for (let step = 0; step < 30 && !(await reader.textContent())?.includes('END_OF_CONTEXT'); step++) {
    const to = Number(await reader.getAttribute('data-context-to'));
    await reader.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect.poll(async () => Number(await reader.getAttribute('data-context-to'))).toBeGreaterThan(to);
    await expect(reader).not.toHaveAttribute('aria-busy', 'true');
    expect(await reader.locator('.reflo-context-page').count()).toBeLessThanOrEqual(7);
  }
  await expect(reader).toContainText('END_OF_CONTEXT');
  const entries = await snapshot(page);
  expect(entries.length).toBeGreaterThan(7);
  expect(entries.some((entry: any) => entry.before === 1)).toBe(true);
  for (const entry of entries) {
    expect(entry.before).toBe(entry.connected ? 0 : 1);
    expect(entry.late).toBe(entry.connected ? 0 : 1);
  }
  await card.getByRole('button', { name: '关闭预览', exact: true }).click();
  await expect(page.locator('.reflo-preview, .reflo-context-page')).toHaveCount(0);
  for (const entry of await snapshot(page)) expect(entry).toMatchObject({ before: 1, late: 1, connected: false });
});

test('very short context pages stop loading at the cap and remain reachable by deliberate scrolling', async ({ page }) => {
  const source = [
    ...Array.from({ length: 120 }, (_, i) => `<!-- Before ${i} -->\n`),
    '$$E=mc^2\\tag{focus}$$', '',
    ...Array.from({ length: 120 }, (_, i) => `<!-- After ${i} -->\n`)
  ].join('\n');
  const { card, reader } = await prepare(page, source);
  await page.evaluate(() => { window.lab.contextCleanup.blank = true; });
  await expand(card);
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  expect(await reader.locator('.reflo-context-page').count()).toBeLessThanOrEqual(7);
  const count = (await snapshot(page)).length;
  // Several animation frames are enough to expose a trim/refill cycle without
  // relying on a long timer or a mock scroll callback.
  await page.evaluate(async () => {
    for (let i = 0; i < 20; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
  expect((await snapshot(page)).length).toBe(count);
  const to = Number(await reader.getAttribute('data-context-to'));
  await reader.evaluate(el => {
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: 300, bubbles: true }));
  });
  await expect.poll(async () => Number(await reader.getAttribute('data-context-to'))).toBeGreaterThan(to);
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  expect(await reader.locator('.reflo-context-page').count()).toBeLessThanOrEqual(7);
  await card.getByRole('button', { name: '关闭预览', exact: true }).click();
  for (const entry of await snapshot(page)) expect(entry).toMatchObject({ before: 1, late: 1, connected: false });
});

/** Playwright visibility alone includes content clipped by a scroll viewport. */
async function actuallyVisibleInReader(content: Locator): Promise<boolean> {
  return content.evaluateAll(elements => elements.some(el => {
    const reader = el.closest('.reflo-preview-context');
    if (!reader) return false;
    const view = reader.getBoundingClientRect(), text = el.getBoundingClientRect();
    return text.height > 0 && text.top >= view.top - .5 && text.bottom <= view.bottom + .5
      && text.left >= view.left - .5 && text.right <= view.right + .5;
  }));
}

async function wheelToBoundary(page: Page, reader: Locator, direction: 'before' | 'after') {
  const boundary = reader.getByText(direction === 'before' ? 'DOCUMENT_FIRST' : 'DOCUMENT_LAST', { exact: true });
  const target = reader.getByRole('heading', { name: 'WheelTarget', exact: true });
  let sawTarget = false;
  await reader.hover();
  for (let step = 0; step < 160; step++) {
    await expect(reader).not.toHaveAttribute('aria-busy', 'true');
    const metrics = await reader.evaluate(el => ({
      pages: el.querySelectorAll('.reflo-context-page').length,
      targets: el.querySelectorAll('.reflo-context-target').length,
      overflow: el.scrollHeight - el.clientHeight,
    }));
    expect(metrics.pages).toBeLessThanOrEqual(7);
    expect(metrics.targets).toBeLessThanOrEqual(1);
    // At the cap this remains a genuinely scrollable viewport, with very little
    // travel: 20 px without the target, or 120 px while its 100 px page is kept.
    if (metrics.pages === 7) {
      expect(metrics.overflow).toBeGreaterThan(0);
      expect(metrics.overflow).toBeLessThanOrEqual(121);
    }
    sawTarget ||= await actuallyVisibleInReader(target);
    if (await actuallyVisibleInReader(boundary)) return { sawTarget };
    // No scrollTop assignment or synthetic wheel dispatch: reproduce the user
    // continuing to turn a physical wheel even at the short window's edge.
    await page.mouse.wheel(0, direction === 'before' ? -120 : 120);
    await page.evaluate(async () => {
      for (let frame = 0; frame < 2; frame++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
  }
  throw new Error(`Real wheel could not make ${direction} document boundary visible`);
}

for (const firstDirection of ['after', 'before'] as const) {
  test(`a capped window of 100px heading-context pages reaches both visible boundaries and reverses across its target, starting ${firstDirection}`, async ({ page }) => {
    test.setTimeout(45000);
    await page.setViewportSize({ width: 1280, height: 1050 });
    await page.goto('/'); await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    const source = [
      '# DOCUMENT_FIRST', '', 'See [[#WheelTarget|Read context]].', '',
      ...Array.from({ length: 80 }, (_, i) => `Before paragraph ${i + 1}.\n`),
      '## WheelTarget', '',
      ...Array.from({ length: 80 }, (_, i) => `After paragraph ${i + 1}.\n`),
      'DOCUMENT_LAST',
    ].join('\n');
    await page.evaluate(source => {
      const { cm, replace } = window.lab;
      replace(0, cm.state.doc.length, source);
      cm.dispatch({ selection: { anchor: 0 } }); cm.scrollDOM.scrollTop = 0;
    }, source);
    // Real rendered paragraph text stays in each page. Fixed compact geometry
    // isolates the capped, barely-overflowing case from theme font differences.
    await page.addStyleTag({ content: `
      .reflo-preview.has-context { height: 790px !important; max-height: 900px !important; }
      .reflo-preview-context { flex: 0 0 680px !important; height: 680px !important; }
      .reflo-context-page, .reflo-context-target { height: 100px !important; min-height: 100px !important; box-sizing: border-box; }
      .reflo-context-page { padding: 5px 18px; }
      .reflo-preview-context :is(p,h1,h2) { margin: 0 !important; font-size: 12px !important; line-height: 16px !important; }
    ` });
    const original = await page.evaluate(() => ({
      path: window.lab.app.workspace.getActiveFile().path, cursor: window.lab.cm.state.selection.main.head,
      source: window.lab.cm.state.doc.toString(), scroll: window.lab.cm.scrollDOM.scrollTop,
      leaves: window.lab.leaves.length, buoys: window.lab.plugin.returnPoints().map((point: any) => point.id),
    }));
    await page.locator('.cm-hmd-internal-link').filter({ hasText: 'Read context' }).hover();
    const card = page.locator('.reflo-preview'), reader = card.locator('.reflo-preview-context');
    await card.getByRole('button', { name: '固定此预览，留在旁边对照', exact: true }).click();
    await expand(card); await expect(reader).toBeVisible();
    await expect.poll(() => reader.locator('.reflo-context-page').count()).toBe(7);
    await expect(reader).not.toHaveAttribute('aria-busy', 'true');
    expect(await reader.locator('.reflo-context-page').evaluateAll(pages => pages.every(el => Math.abs(el.getBoundingClientRect().height - 100) < 1))).toBe(true);
    expect(await reader.evaluate(el => el.clientHeight)).toBe(680);

    const opposite = firstDirection === 'after' ? 'before' : 'after';
    const directions: Array<'before' | 'after'> = [firstDirection, opposite, firstDirection];
    for (const [leg, direction] of directions.entries()) {
      const result = await wheelToBoundary(page, reader, direction);
      if (leg > 0) expect(result.sawTarget).toBe(true);
      await expect(reader).toHaveAttribute(direction === 'before' ? 'data-context-from' : 'data-context-to', direction === 'before' ? '0' : String(source.length));
    }
    expect(await page.evaluate(() => ({
      path: window.lab.app.workspace.getActiveFile().path, cursor: window.lab.cm.state.selection.main.head,
      source: window.lab.cm.state.doc.toString(), scroll: window.lab.cm.scrollDOM.scrollTop,
      leaves: window.lab.leaves.length, buoys: window.lab.plugin.returnPoints().map((point: any) => point.id),
    }))).toEqual(original);
    await card.getByRole('button', { name: '关闭预览', exact: true }).click();
    await expect(page.locator('.reflo-preview,.reflo-context-page')).toHaveCount(0);
  });
}
