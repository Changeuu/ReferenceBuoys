import { test, expect, type Locator, type Page } from '@playwright/test';

// Use Chromium's real clipboard implementation; no copy handler, execCommand,
// clipboard mock, or programmatically installed Selection/Range is involved.
test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

const paragraphs = [
  'COPY_START first paragraph.',
  'COPY_MIDDLE second paragraph.',
  'COPY_END third paragraph.',
];
const note = [
  '# Destination', '', ...Array.from({ length: 18 }, (_, i) => `Before ${i}. ${'Earlier context. '.repeat(8)}\n`),
  '## Copy target', '', ...paragraphs.flatMap(text => [text, '']),
  ...Array.from({ length: 30 }, (_, i) => `Following ${i}. ${'Later context. '.repeat(8)}\n`),
  '## Next section', '', 'Outside compact preview.',
].join('\n');

async function origin(page: Page) {
  return page.evaluate(() => ({
    source: window.lab.cm.state.doc.toString(), cursor: window.lab.cm.state.selection.toJSON(),
    scroll: window.lab.cm.scrollDOM.scrollTop, path: window.lab.app.workspace.getActiveFile().path,
    leaves: window.lab.leaves.length, buoys: window.lab.plugin.returnPoints().map((point: any) => point.id),
  }));
}

async function setup(page: Page, remote = false) {
  await page.goto('/'); await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  // Obsidian's desktop shell is not selectable by default. The preview must
  // explicitly restore normal text selection inside its rendered content.
  await page.addStyleTag({ content: 'body { user-select: none; -webkit-user-select: none; }' });
  await page.evaluate(({ note, remote }) => {
    const { cm, replace, addFile } = window.lab;
    if (remote) addFile('Physics/Remote Copy.md', note);
    replace(0, cm.state.doc.length, '# SOURCE_TEXT\n\nSee '
      + (remote ? '[[Remote Copy#Copy target|Preview paragraph]]' : '[[#Copy target|Preview paragraph]]')
      + '.\n\n' + (remote ? 'Original source text.' : note));
    cm.dispatch({ selection: { anchor: 0 } }); cm.scrollDOM.scrollTop = 0; cm.focus();
  }, { note, remote });
  const original = await origin(page);
  await page.locator('.cm-hmd-internal-link').filter({ hasText: 'Preview paragraph' }).hover();
  const card = page.locator('.reflo-preview');
  await expect(card).toBeVisible();
  await expect(card).not.toHaveClass(/is-pinned/);
  return { card, original };
}

/** Measure rendered glyphs only. The actual selection is created by mouse drag. */
async function textPoint(locator: Locator, end: boolean) {
  return locator.evaluate((el, end) => {
    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = []; let node: Node | null;
    while ((node = walker.nextNode())) if (node.textContent?.length) nodes.push(node as Text);
    const text = end ? nodes.at(-1)! : nodes[0];
    const offset = end ? text.length - 1 : 0;
    const range = el.ownerDocument.createRange(); range.setStart(text, offset); range.setEnd(text, offset + 1);
    const rect = range.getBoundingClientRect();
    return { x: end ? rect.right - 1 : rect.left + 1, y: rect.top + rect.height / 2 };
  }, end);
}

async function selectParagraphs(page: Page, content: Locator) {
  const first = await textPoint(content.getByText(paragraphs[0], { exact: true }), false);
  const last = await textPoint(content.getByText(paragraphs[2], { exact: true }), true);
  await page.mouse.move(first.x, first.y); await page.mouse.down({ button: 'left' });
  // The first motion is vertical, not a special Shift or horizontal gesture.
  await page.mouse.move(first.x, first.y + 14, { steps: 2 });
  await page.mouse.move(last.x, last.y, { steps: 12 }); await page.mouse.up({ button: 'left' });
  const selection = await page.evaluate(() => document.getSelection()?.toString() ?? '');
  for (const paragraph of paragraphs) expect(selection).toContain(paragraph);
  return selection;
}

async function copySelection(page: Page, selected: string) {
  await page.evaluate(() => navigator.clipboard.writeText('__reference_buoys_copy_sentinel__'));
  await page.keyboard.press('Control+c');
  // Windows clipboard newlines can be CRLF while DOM Selection uses LF.
  await expect.poll(async () => (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n'))
    .toBe(selected.replace(/\r\n/g, '\n'));
}

for (const remote of [false, true]) for (const expanded of [false, true]) {
  test(`${remote ? 'cross-note' : 'same-note'} ${expanded ? 'expanded' : 'compact'} unpinned heading preview supports vertical multi-paragraph drag and real Ctrl+C`, async ({ page }) => {
    const { card, original } = await setup(page, remote);
    if (expanded) await card.getByRole('button', { name: '展开上下文', exact: true }).click();
    const content = card.locator(expanded ? '.reflo-preview-context' : ':scope > .reflo-preview-body');
    await expect(content).toBeVisible(); await expect(content).not.toHaveAttribute('aria-busy', 'true');
    await expect(content.getByText(paragraphs[0], { exact: true })).toBeVisible();
    await card.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)).then(() => undefined));
    const box = (await card.boundingBox())!, scroll = await content.evaluate(el => el.scrollTop);
    const selected = await selectParagraphs(page, content);
    expect(await content.evaluate(el => el.scrollTop)).toBe(scroll);
    await expect(card).not.toHaveClass(/is-pinned/);
    const after = (await card.boundingBox())!;
    expect(Math.abs(after.x - box.x)).toBeLessThan(1); expect(Math.abs(after.y - box.y)).toBeLessThan(1);
    // An ordinary hover card must not disappear with a live text selection
    // merely because the mouse is moved away before pressing Ctrl+C.
    await page.mouse.move(15, 15); await page.waitForTimeout(450);
    await expect(card).toBeVisible();
    await copySelection(page, selected);
    // The preview is a focused read-only surface, not another note editor.
    const rendered = await content.textContent();
    const destination = await page.evaluate(() => window.lab.files.get('Physics/Remote Copy.md')?.source ?? null);
    expect(await card.evaluate(el => el.contains(el.ownerDocument.activeElement))).toBe(true);
    await page.keyboard.type('x');
    await page.evaluate(() => navigator.clipboard.writeText('PASTE_MUST_NOT_EDIT_THE_PREVIEW'));
    await page.keyboard.press('Control+v');
    expect(await content.textContent()).toBe(rendered);
    expect(await origin(page)).toEqual(original);
    expect(await page.evaluate(() => window.lab.files.get('Physics/Remote Copy.md')?.source ?? null)).toBe(destination);
    // Re-copy the actual original selection after both input attempts.
    expect(await page.evaluate(() => document.getSelection()?.toString() ?? '')).toBe(selected);
    await copySelection(page, selected);
    await card.getByRole('button', { name: '关闭预览', exact: true }).click();
    await expect(card).toHaveCount(0);
    if (remote && expanded) {
      await page.evaluate(() => {
        const input = document.createElement('textarea'); input.setAttribute('aria-label', 'Ordinary copy outside preview');
        input.value = 'NORMAL_COPY_OUTSIDE_PREVIEW';
        Object.assign(input.style, { position: 'fixed', left: '8px', bottom: '8px', zIndex: '99999' });
        document.body.appendChild(input);
      });
      await page.getByRole('textbox', { name: 'Ordinary copy outside preview' }).click();
      await page.keyboard.press('Control+a'); await page.keyboard.press('Control+c');
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('NORMAL_COPY_OUTSIDE_PREVIEW');
      expect(await origin(page)).toEqual(original);
    }
  });
}

test('text selection leaves wheel scrolling, blank-padding grabs and header dragging available', async ({ page }) => {
  const { card, original } = await setup(page, true);
  await card.getByRole('button', { name: '展开上下文', exact: true }).click();
  const reader = card.locator('.reflo-preview-context');
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  const before = (await card.boundingBox())!;
  const wheelTop = await reader.evaluate(el => el.scrollTop);
  await reader.hover(); await page.mouse.wheel(0, 130);
  await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBeGreaterThan(wheelTop + 50);
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  const padding = await reader.evaluate(el => {
    const view = el.getBoundingClientRect();
    for (let y = view.top + 75; y < view.bottom - 25; y += 15) {
      const x = view.left + 6, hit = el.ownerDocument.elementFromPoint(x, y);
      if (hit?.matches('.reflo-context-page,.reflo-context-target,.reflo-preview-body,.reflo-preview-context')) return { x, y };
    }
    throw new Error('No visible blank context padding');
  });
  const grabTop = await reader.evaluate(el => el.scrollTop);
  await page.mouse.move(padding.x, padding.y); await page.mouse.down();
  await page.mouse.move(padding.x, padding.y - 60, { steps: 8 }); await page.mouse.up();
  await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBeGreaterThan(grabTop + 30);
  const afterGrab = (await card.boundingBox())!;
  expect(Math.abs(afterGrab.x - before.x)).toBeLessThan(1); expect(Math.abs(afterGrab.y - before.y)).toBeLessThan(1);
  const header = (await card.locator('.reflo-preview-identity').boundingBox())!;
  await page.mouse.move(header.x + 15, header.y + 15); await page.mouse.down();
  await page.mouse.move(header.x + 105, header.y + 35, { steps: 8 }); await page.mouse.up();
  await expect(card).toHaveClass(/is-pinned/);
  expect((await card.boundingBox())!.x - afterGrab.x).toBeGreaterThan(70);
  expect(await origin(page)).toEqual(original);
});

test('a real drag across more than seven short context pages keeps its copyable start and releases retained pages afterward', async ({ page }) => {
  test.setTimeout(45000);
  const { card, original } = await setup(page, true);
  await page.evaluate(() => {
    const parts = ['# Remote', '', ...Array.from({ length: 40 }, (_, i) => `Before ${i}.\n`), '## Copy target', '',
      ...Array.from({ length: 250 }, (_, i) => `PARA_${String(i).padStart(3, '0')} selectable text.\n`)];
    window.lab.modifyFile('Physics/Remote Copy.md', parts.join('\n'));
  });
  await page.addStyleTag({ content: `
    .reflo-preview.has-context { height: 390px !important; }
    .reflo-preview-context { flex: 0 0 280px !important; height: 280px !important; }
    .reflo-context-page { height: 100px; padding: 5px 18px; }
    .reflo-preview-context p { margin: 0 !important; font-size: 12px; line-height: 17px; }
  ` });
  await card.getByRole('button', { name: '展开上下文', exact: true }).click();
  const reader = card.locator('.reflo-preview-context');
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  const start = await textPoint(reader.getByText('PARA_000 selectable text.', { exact: true }), false);
  const view = (await reader.boundingBox())!, edge = { x: start.x + 75, y: view.y + view.height - 24 };
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(start.x, start.y + 14, { steps: 2 });
  await page.mouse.move(edge.x, edge.y, { steps: 8 });
  for (let step = 0; step < 30; step++) {
    const selected = await page.evaluate(() => document.getSelection()?.toString() ?? '');
    if (selected.includes('PARA_045')) break;
    await page.mouse.wheel(0, 140);
    await expect(reader).not.toHaveAttribute('aria-busy', 'true');
    await page.evaluate(async () => {
      for (let frame = 0; frame < 2; frame++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    await page.mouse.move(edge.x + (step % 2), edge.y, { steps: 2 });
  }
  await page.mouse.up();
  const selected = await page.evaluate(() => document.getSelection()?.toString() ?? '');
  expect(selected).toContain('PARA_000 selectable text.'); expect(selected).toContain('PARA_045');
  expect(await reader.locator('.reflo-context-page').count()).toBeGreaterThan(7);
  await copySelection(page, selected);
  const retained = await reader.locator('.reflo-context-page').count();
  // An old, completed selection must not make every subsequently read page
  // permanent. It may retain its own pages plus the usual reading window.
  for (let step = 0; step < 20; step++) {
    await page.mouse.wheel(0, 140); await expect(reader).not.toHaveAttribute('aria-busy', 'true');
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    expect(await reader.locator('.reflo-context-page').count()).toBeLessThanOrEqual(retained + 7);
  }
  const clear = await reader.evaluate(el => {
    const view = el.getBoundingClientRect();
    const p = [...el.querySelectorAll('p')].find(p => {
      const box = p.getBoundingClientRect(); return box.top > view.top + 5 && box.bottom < view.bottom - 5;
    })!;
    const box = p.getBoundingClientRect(); return { x: box.left + 2, y: box.top + box.height / 2 };
  });
  await page.mouse.click(clear.x, clear.y);
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString() ?? '')).toBe('');
  await expect.poll(() => reader.locator('.reflo-context-page').count()).toBeLessThanOrEqual(7);
  expect(await origin(page)).toEqual(original);
});
