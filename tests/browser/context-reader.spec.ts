import { test, expect, type Locator, type Page } from '@playwright/test';

const paragraph = (side: string, i: number) => `${side}段落 ${i}：` + '这里是需要连续对照的推导说明，保留原有阅读位置。'.repeat(18);
const longNote = [
  '# CONTEXT_BEGIN', '', '开始边界', '',
  ...Array.from({ length: 36 }, (_, i) => paragraph('前文', i + 1) + '\n'),
  '$$p=mv\\tag{before}$$', '', '紧邻目标的前文', '',
  '$$E=mc^2\\tag{focus}$$', '', '紧邻目标的后文', '',
  '$$F=ma\\tag{after}$$', '',
  ...Array.from({ length: 12 }, (_, i) => paragraph('后文', i + 1) + '\n'),
  '## CONTEXT_NEXT_SECTION', '',
  '| 量 | 数值 |', '| --- | --- |', '| 推导项 | $x^2$ |', '',
  ...Array.from({ length: 24 }, (_, i) => paragraph('后文', i + 13) + '\n'),
  'CONTEXT_END', ''
].join('\n');

async function ready(page: Page, mobile = false) {
  await page.goto(mobile ? '/?mobile' : '/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
}

async function seed(page: Page, remote = false) {
  await page.evaluate(({ longNote, remote }) => {
    const { cm, replace, addFile } = window.lab;
    if (remote) {
      addFile('远端推导.md', longNote);
      replace(0, cm.state.doc.length, '# 正在阅读的笔记\n\n参见 @{远端推导}{focus}。\n\n' + '来源笔记内容。\n\n'.repeat(40));
    } else replace(0, cm.state.doc.length, '# 来源\n\n查看 @{focus}。\n\n' + longNote);
    cm.dispatch({ selection: { anchor: 0 } }); cm.scrollDOM.scrollTop = 0;
  }, { longNote, remote });
}

async function open(page: Page, mobile = false) {
  const reference = page.getByRole('button', { name: '（式 focus）', exact: true });
  if (mobile) await reference.tap(); else await reference.hover();
  const card = page.locator('.reflo-preview');
  await expect(card.locator('.reflo-preview-body mjx-container')).toHaveCount(1);
  const beforeHeight = (await card.boundingBox())!.height;
  if (mobile) await card.getByRole('button', { name: '展开上下文', exact: true }).tap();
  else await card.getByRole('button', { name: '展开上下文', exact: true }).click();
  const reader = card.locator('.reflo-preview-context');
  await expect(reader).toBeVisible();
  await expect(reader.locator('.reflo-context-target .reflo-preview-body')).toHaveCount(1);
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  return { card, reader, beforeHeight };
}

async function bounds(reader: Locator) {
  return reader.locator('.reflo-context-page').evaluateAll(elements => ({
    count: elements.length,
    from: Math.min(...elements.map(el => Number((el as HTMLElement).dataset.from))),
    to: Math.max(...elements.map(el => Number((el as HTMLElement).dataset.to))),
  }));
}

/** Use the native scroll position to advance the bounded reader, waiting for
 * actual rendered ranges rather than assuming fixed timing or page height. */
async function reach(reader: Locator, text: string, direction: 'before' | 'after') {
  for (let step = 0; step < 70; step++) {
    if ((await reader.textContent())?.includes(text)) return;
    await expect(reader).not.toHaveAttribute('aria-busy', 'true');
    const previous = await bounds(reader);
    await reader.evaluate((el, direction) => { el.scrollTop = direction === 'after' ? el.scrollHeight : 0; }, direction);
    await expect.poll(async () => {
      const next = await bounds(reader);
      return (await reader.textContent())?.includes(text)
        || (direction === 'after' ? next.to > previous.to : next.from < previous.from);
    }).toBeTruthy();
    await expect(reader).not.toHaveAttribute('aria-busy', 'true');
    expect((await bounds(reader)).count).toBeLessThanOrEqual(7);
  }
  throw new Error(`Did not reach ${text} in ${direction} direction`);
}

async function targetVisible(reader: Locator) {
  return reader.evaluate(el => {
    const target = el.querySelector('.reflo-context-target');
    if (!target) return false;
    const view = el.getBoundingClientRect(), rect = target.getBoundingClientRect();
    return rect.bottom > view.top && rect.top < view.bottom;
  });
}

async function state(page: Page) {
  return page.evaluate(() => ({
    path: window.lab.app.workspace.getActiveFile().path,
    source: window.lab.cm.state.doc.toString(), scroll: window.lab.cm.scrollDOM.scrollTop,
    cursor: window.lab.cm.state.selection.main.head,
    leaves: window.lab.leaves.length, points: window.lab.plugin.returnPoints().map((p: any) => p.id),
  }));
}

async function swipe(page: Page, reader: Locator) {
  const box = (await reader.boundingBox())!;
  const x = box.x + Math.min(100, box.width / 2), y = box.y + box.height * .8;
  const dy = -Math.min(240, box.height * .6);
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 8; i++) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + dy * i / 8 }] });
      await page.waitForTimeout(20);
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
}

async function settledScroll(reader: Locator): Promise<number> {
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  return reader.evaluate(el => new Promise<number>(resolve => {
    let top = el.scrollTop, height = el.scrollHeight, stableFrames = 0;
    const sample = () => {
      const nextTop = el.scrollTop, nextHeight = el.scrollHeight;
      if (nextTop === top && nextHeight === height && el.getAttribute('aria-busy') !== 'true') stableFrames++;
      else stableFrames = 0;
      top = nextTop; height = nextHeight;
      if (stableFrames >= 6) resolve(top);
      else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }));
}

test('continuous context starts at the formula, reads across sections in both directions and keeps bounded rendered pages', async ({ page }) => {
  test.setTimeout(45000);
  await ready(page); await seed(page);
  // Keep one real earlier jump in the stack while reading the popup; scrolling
  // the note back manually must not consume that return point.
  await page.getByRole('button', { name: '（式 focus）', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(1);
  await expect.poll(() => page.evaluate(() => window.lab.cm.scrollDOM.scrollTop)).toBeGreaterThan(300);
  await page.evaluate(() => {
    window.lab.cm.dispatch({ selection: { anchor: 0 } }); window.lab.cm.scrollDOM.scrollTop = 0;
  });
  const original = await state(page);
  const { card, reader, beforeHeight } = await open(page);
  await expect.poll(async () => (await card.boundingBox())!.height).toBeGreaterThan(beforeHeight + 100);
  await expect.poll(() => targetVisible(reader)).toBe(true);
  await expect(reader).toContainText('紧邻目标的前文');
  await expect(reader).toContainText('紧邻目标的后文');
  await expect(reader.locator('mjx-merror')).toHaveCount(0);

  const previousTop = await reader.evaluate(el => el.scrollTop);
  await reader.hover(); await page.mouse.wheel(0, 360);
  await expect.poll(() => reader.evaluate(el => el.scrollTop)).not.toBe(previousTop);
  await reach(reader, 'CONTEXT_NEXT_SECTION', 'after');
  await reach(reader, '推导项', 'after');
  await expect(reader.locator('h2')).toContainText('CONTEXT_NEXT_SECTION');
  await expect(reader.locator('table')).toContainText('推导项');
  await expect(reader.locator('table mjx-container')).toHaveCount(1);
  await reach(reader, 'CONTEXT_END', 'after');
  expect((await bounds(reader)).count).toBeLessThanOrEqual(7);
  await reach(reader, 'CONTEXT_BEGIN', 'before');
  await reach(reader, '紧邻目标的后文', 'after');
  await expect(reader.locator('.reflo-context-target')).toHaveCount(1);
  await reader.evaluate(el => {
    const target = el.querySelector('.reflo-context-target')!;
    el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - 60;
  });
  await expect.poll(() => targetVisible(reader)).toBe(true);
  expect(await state(page)).toEqual(original);
  await card.screenshot({ path: '.qa/context-continuous.png', animations: 'disabled' });

  await card.getByRole('button', { name: '收起上下文', exact: true }).click();
  await expect(reader).toBeHidden();
  await expect(card.locator(':scope > .reflo-preview-body')).toHaveCount(1);
  await expect(card.locator('.reflo-context-page')).toHaveCount(0);
  await expect(card.locator('.reflo-preview-body mjx-container')).toHaveCount(1);
  await card.getByRole('button', { name: '关闭预览', exact: true }).click();
  await expect(page.locator('.reflo-preview,.reflo-context-page')).toHaveCount(0);
});

test('remote context uses the destination markdown and closes cleanly without navigating the source', async ({ page }) => {
  await ready(page); await seed(page, true);
  const original = await state(page);
  const { card, reader } = await open(page);
  await expect(reader.locator('.reflo-context-page[data-render-path="远端推导.md"]').first()).toBeVisible();
  await expect.poll(() => targetVisible(reader)).toBe(true);
  await reader.hover(); await page.mouse.wheel(0, 900);
  await expect(reader.locator('mjx-merror')).toHaveCount(0);
  expect(await state(page)).toEqual(original);
  // Closing while another edge load may be starting must not recreate a card.
  await reader.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await card.getByRole('button', { name: '关闭预览', exact: true }).click();
  await expect(page.locator('.reflo-context-page,.reflo-preview')).toHaveCount(0);
  await page.getByRole('button', { name: '（式 focus）', exact: true }).hover();
  await expect(page.locator('.reflo-preview')).toBeVisible();
  await page.getByRole('button', { name: '展开上下文', exact: true }).click();
  await expect(page.locator('.reflo-context-page').first()).toBeAttached();
  await page.evaluate(() => { window.lab.plugin.onunload(); window.lab.plugin.unload(); });
  await expect(page.locator('.reflo-preview,.reflo-context-page')).toHaveCount(0);
  expect(await state(page)).toEqual(original);
});

test('default expanded context supports real content grabbing while paragraph text remains selectable', async ({ page }) => {
  await ready(page); await seed(page);
  await page.evaluate(async () => { window.lab.plugin.settings.showContext = true; await window.lab.plugin.saveSettings(); });
  const original = await state(page);
  await page.getByRole('button', { name: '（式 focus）', exact: true }).hover();
  const card = page.locator('.reflo-preview'), reader = card.locator('.reflo-preview-context');
  await expect(reader).toBeVisible();
  await expect(card.getByRole('button', { name: '收起上下文', exact: true })).toBeVisible();
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  await expect.poll(() => targetVisible(reader)).toBe(true);
  const cardBefore = (await card.boundingBox())!;
  const target = reader.locator('.reflo-context-target');
  const targetBefore = (await target.boundingBox())!.y;
  // A vertical content grab must never drag the whole popup. Paragraphs can
  // also be grabbed with the primary button; Shift-drag keeps text selection.
  const math = (await target.locator('mjx-container').boundingBox())!;
  const x = math.x + math.width / 2, y = math.y + math.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x, y - 110, { steps: 8 }); await page.mouse.up();
  await expect.poll(async () => (await target.boundingBox())!.y).toBeLessThan(targetBefore - 50);
  const cardAfter = (await card.boundingBox())!;
  expect(Math.abs(cardAfter.x - cardBefore.x)).toBeLessThan(3);
  expect(Math.abs(cardAfter.y - cardBefore.y)).toBeLessThan(3);

  const paragraph = reader.getByText('紧邻目标的后文', { exact: true });
  await reader.evaluate(el => {
    const target = el.querySelector('.reflo-context-target')!;
    el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - 60;
  });
  await paragraph.scrollIntoViewIfNeeded();
  const paragraphBox = (await paragraph.boundingBox())!;
  const paragraphScroll = await reader.evaluate(el => el.scrollTop);
  const paragraphX = paragraphBox.x + 12, paragraphY = paragraphBox.y + paragraphBox.height / 2;
  await page.mouse.move(paragraphX, paragraphY); await page.mouse.down({ button: 'left' });
  await page.mouse.move(paragraphX, paragraphY - 70, { steps: 8 }); await page.mouse.up({ button: 'left' });
  await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBeGreaterThan(paragraphScroll + 40);
  expect(Math.abs((await card.boundingBox())!.y - cardBefore.y)).toBeLessThan(3);

  await paragraph.scrollIntoViewIfNeeded();
  const text = await paragraph.evaluate(el => {
    el.ownerDocument.getSelection()?.removeAllRanges();
    const range = el.ownerDocument.createRange(); range.selectNodeContents(el);
    const box = range.getBoundingClientRect();
    return { left: box.left, right: box.right, y: box.top + box.height / 2 };
  });
  const scrollBefore = await reader.evaluate(el => el.scrollTop);
  await page.keyboard.down('Shift');
  await page.mouse.move(text.left + 1, text.y); await page.mouse.down();
  await page.mouse.move(text.right - 1, text.y, { steps: 6 }); await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString() ?? '')).toContain('紧邻目标');
  expect(await reader.evaluate(el => el.scrollTop)).toBe(scrollBefore);
  expect(await state(page)).toEqual(original);
});

test.describe('touch context reading', () => {
  test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
  test('a remote context has one finger-scroll viewport, survives minimize/restore and returns the target on collapse', async ({ page }) => {
    await ready(page, true); await seed(page, true);
    const original = await state(page);
    const { card, reader, beforeHeight } = await open(page, true);
    await expect.poll(async () => (await card.boundingBox())!.height).toBeGreaterThan(beforeHeight + 80);
    await expect.poll(() => targetVisible(reader)).toBe(true);
    const targetY = await reader.locator('.reflo-context-target').evaluate(el => el.getBoundingClientRect().top);
    await swipe(page, reader);
    await expect.poll(() => reader.locator('.reflo-context-target').evaluate(el => el.getBoundingClientRect().top)).toBeLessThan(targetY - 30);
    await expect(reader).not.toHaveAttribute('aria-busy', 'true');
    expect(await state(page)).toEqual(original);
    // Wait for native touch inertia and pending page layout to settle before
    // fixing the position. Minimize/restore must retain that exact position.
    await settledScroll(reader);
    await reader.evaluate(el => { el.scrollTop += 360; });
    const scroll = await settledScroll(reader);
    const minimize = card.getByRole('button', { name: '收起预览', exact: true });
    await minimize.evaluate(button => {
      const viewport = button.closest('.reflo-preview')!.querySelector('.reflo-preview-context')!;
      button.addEventListener('pointerdown', () => {
        button.setAttribute('data-test-scroll-at-minimize', String(viewport.scrollTop));
      }, { capture: true, once: true });
    });
    await minimize.tap();
    const scrollAtMinimize = Number(await card.locator('[data-test-scroll-at-minimize]').getAttribute('data-test-scroll-at-minimize'));
    expect(scrollAtMinimize).toBe(scroll);
    await expect(card).toBeHidden();
    await page.locator('.reflo-mobile-preview-tab').tap();
    await expect(card).toBeVisible();
    await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBe(scrollAtMinimize);
    await card.getByRole('button', { name: '收起上下文', exact: true }).tap();
    await expect(reader).toBeHidden();
    await expect(card.locator(':scope > .reflo-preview-body mjx-container')).toHaveCount(1);
    await expect(card.locator('.reflo-context-page')).toHaveCount(0);
    expect(await state(page)).toEqual(original);
    await card.getByRole('button', { name: '关闭预览', exact: true }).tap();
    await expect(page.locator('.reflo-preview,.reflo-mobile-preview-tab')).toHaveCount(0);
  });
});
