import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

const inline = '$x_i^2+\\alpha$';
const display = '$$E=mc^2\\tag{2.1.Gauss}$$';
const first = `OMIT_BEFORE BEGIN inline ${inline}; local @{1.1.b}; visual （式 1.1.b）.`;
const last = 'Remote @{第二章}{1.1.Gauss}; visual （式 1.1.Gauss）; code `@{1.1.b}` and `$z+1$`; END_MARK OMIT_AFTER.';
const plainLast = 'Remote @{第二章}{1.1.Gauss}; visual （式 1.1.Gauss）; code `@{1.1.b}` and `$z+1$`; END_MARK';
const filler = Array.from({ length: 14 }, (_, i) => `BETWEEN_${String(i).padStart(2, '0')} ordinary text.`);
const selectedBlocks = (acrossPages: boolean) => [
  first.slice('OMIT_BEFORE '.length),
  ...(acrossPages ? filler.slice(0, 7) : []), display,
  ...(acrossPages ? filler.slice(7) : []), plainLast,
];
const documentFor = (acrossPages: boolean) => [
  '# Destination', '', ...Array.from({ length: 12 }, (_, i) => `Earlier paragraph ${i}.\n`),
  '## Mixed copy', '', first, '',
  ...(acrossPages ? filler.slice(0, 7).flatMap(text => [text, '']) : []), display, '',
  ...(acrossPages ? filler.slice(7).flatMap(text => [text, '']) : []), last, '',
  ...Array.from({ length: 16 }, (_, i) => `AFTER_SELECTION_${i} continues outside the copied range.\n`),
  '## Outside the selection', '', '$$q=1\\tag{1.1.b}$$', '', 'OUTSIDE_SECTION',
].join('\n');

async function unchanged(page: Page) {
  return page.evaluate(() => ({
    source: window.lab.cm.state.doc.toString(), cursor: window.lab.cm.state.selection.toJSON(),
    scroll: window.lab.cm.scrollDOM.scrollTop, path: window.lab.app.workspace.getActiveFile().path,
    leaves: window.lab.leaves.length, buoys: window.lab.plugin.returnPoints().map((point: any) => point.id),
    remote: window.lab.files.get('Physics/Copy Chapter.md')?.source,
  }));
}

async function prepare(page: Page, remote: boolean, acrossPages = false, noteOverride?: string) {
  await page.goto('/'); await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.addStyleTag({ content: 'body { user-select: none; -webkit-user-select: none; }' });
  const note = noteOverride ?? documentFor(acrossPages);
  await page.evaluate(({ note, remote }) => {
    const { cm, replace, addFile, MarkdownRenderer, plugin } = window.lab;
    // Apply the real plugin's Reading View postprocessors to this test's
    // compact bodies, as Obsidian does. Context pages deliberately skip them.
    // This local wrapper changes no other test's renderer or production code.
    const render = MarkdownRenderer.render;
    MarkdownRenderer.render = async function (...args: any[]) {
      await render.apply(this, args);
      const el = args[2] as HTMLElement, path = args[3] as string;
      if (!el.classList.contains('reflo-preview-body') || el.closest('.reflo-context-page')) return;
      const index = await plugin.getIndex(path);
      const at = index.source.indexOf('## Mixed copy');
      const lineStart = index.source.slice(0, at).split('\n').length - 1;
      for (const process of plugin.processors) await process(el, { sourcePath: path, getSectionInfo: () => ({ lineStart }) });
    };
    addFile('第二章.md', '$$g=1\\tag{1.1.Gauss}$$');
    addFile('Physics/第二章.md', '$$g=1\\tag{1.1.Gauss}$$');
    if (remote) addFile('Physics/Copy Chapter.md', note);
    replace(0, cm.state.doc.length, '# Source\n\nSee '
      + (remote ? '[[Copy Chapter#Mixed copy|Copy mixed content]]' : '[[#Mixed copy|Copy mixed content]]')
      + '.\n\n' + (remote ? 'Original source stays here.' : note));
    cm.dispatch({ selection: { anchor: 0 } }); cm.scrollDOM.scrollTop = 0; cm.focus();
  }, { note, remote });
  const original = await unchanged(page);
  await page.locator('.cm-hmd-internal-link').filter({ hasText: 'Copy mixed content' }).hover();
  const card = page.locator('.reflo-preview');
  await expect(card).toBeVisible(); await expect(card).not.toHaveClass(/is-pinned/);
  return { card, original };
}

/** Use a Range solely to locate one glyph; mouse input creates the selection. */
async function markerPoint(root: Locator, marker: string, after = false) {
  return root.evaluate((el, { marker, after }) => {
    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = node as Text, at = text.data.indexOf(marker);
      if (at < 0 || text.parentElement?.closest('mjx-container')) continue;
      const offset = at + (after ? marker.length - 1 : 0);
      const range = el.ownerDocument.createRange(); range.setStart(text, offset); range.setEnd(text, offset + 1);
      const rect = range.getBoundingClientRect();
      return { x: after ? rect.right - 1 : rect.left + 1, y: rect.top + rect.height / 2 };
    }
    throw new Error(`Missing marker ${marker}`);
  }, { marker, after });
}

async function clipboard(page: Page) {
  await page.evaluate(() => navigator.clipboard.writeText('__mixed_copy_sentinel__'));
  await page.keyboard.press('Control+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('__mixed_copy_sentinel__');
  return (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
}

function expectSourceCopy(copied: string, acrossPages: boolean) {
  // Blank-line counts can differ between native paragraph and display-math
  // blocks; token contents and partial paragraph boundaries must be exact.
  expect(copied.trim().replace(/\n[ \t]*\n+/g, '\n')).toBe(selectedBlocks(acrossPages).join('\n'));
  expect(copied).not.toContain('OMIT_BEFORE'); expect(copied).not.toContain('OMIT_AFTER');
  expect(copied).not.toContain('OUTSIDE_SECTION'); expect(copied).not.toContain('<mjx');
  expect(copied.match(/\\tag\{2\.1\.Gauss\}/g)).toHaveLength(1);
  expect(copied.match(/@\{第二章\}\{1\.1\.Gauss\}/g)).toHaveLength(1);
  expect(copied.match(/（式 1\.1\.b）/g)).toHaveLength(1);
  expect(copied.match(/（式 1\.1\.Gauss）/g)).toHaveLength(1);
}

for (const remote of [false, true]) for (const expanded of [false, true]) {
  test(`${remote ? 'cross-note' : 'same-note'} ${expanded ? 'expanded' : 'compact'} mixed selection copies LaTeX and real reference source without rewriting lookalikes`, async ({ page }) => {
    const { card, original } = await prepare(page, remote);
    if (expanded) await card.getByRole('button', { name: '展开上下文', exact: true }).click();
    const content = card.locator(expanded ? '.reflo-preview-context' : ':scope > .reflo-preview-body');
    await expect(content).not.toHaveAttribute('aria-busy', 'true');
    await expect(content.locator('mjx-container')).toHaveCount(2);
    await expect(content.locator('mjx-container[display="true"]')).toHaveCount(1);
    await expect(content.locator('mjx-merror')).toHaveCount(0);
    await expect(content.locator('code')).toHaveText(['@{1.1.b}', '$z+1$']);
    const lookalikes = await content.evaluate(el => ({
      local: (el.textContent?.match(/（式 1\.1\.b）/g) ?? []).length,
      remote: (el.textContent?.match(/（式 1\.1\.Gauss）/g) ?? []).length,
    }));
    expect(lookalikes).toEqual({ local: 2, remote: 2 });
    if (!expanded) await expect(content.locator('button.reflo-reference')).toHaveCount(2);
    await card.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)).then(() => undefined));
    const start = await markerPoint(content, 'BEGIN'), end = await markerPoint(content, 'END_MARK', true);
    const view = (await content.boundingBox())!;
    expect(start.y).toBeGreaterThan(view.y); expect(end.y).toBeLessThan(view.y + view.height);
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    await page.mouse.move(start.x, start.y + 14, { steps: 2 });
    await page.mouse.move(end.x, end.y, { steps: 12 }); await page.mouse.up();
    const selected = await page.evaluate(() => document.getSelection()?.toString() ?? '');
    expect(selected).toContain('BEGIN'); expect(selected).toContain('END_MARK');
    const rendered = await content.textContent();
    expectSourceCopy(await clipboard(page), false);
    // Copy reconstruction must not turn this read-only preview into an editor
    // or replace the user's real selection with a synthetic full-source range.
    expect(await page.evaluate(() => document.getSelection()?.toString() ?? '')).toBe(selected);
    await page.keyboard.type('x');
    await page.evaluate(() => navigator.clipboard.writeText('DO_NOT_PASTE'));
    await page.keyboard.press('Control+v');
    expect(await content.textContent()).toBe(rendered);
    expect(await unchanged(page)).toEqual(original);
    const copiedAgain = await clipboard(page);
    expectSourceCopy(copiedAgain, false);
    await card.getByRole('button', { name: '关闭预览', exact: true }).click();
    if (remote && expanded) {
      // Exercise the destination editor's real paste pipeline, not replace().
      await page.evaluate(async () => {
        window.lab.addFile('Physics/Pasted Copy.md', '');
        await window.lab.openFile('Physics/Pasted Copy.md');
        window.lab.cm.focus();
      });
      await page.keyboard.press('Control+v');
      await expect.poll(() => page.evaluate(() => window.lab.cm.state.doc.toString())).toBe(copiedAgain);
      const pasted = await page.evaluate(async () => {
        const { cm, plugin, view, MarkdownRenderer, app } = window.lab;
        const index = await window.lab.index();
        const remoteReference = index.references.find((ref: any) => ref.noteName === '第二章');
        const destinations = remoteReference
          ? await plugin.referenceTargets(view.file.path, remoteReference.key, remoteReference.noteName) : [];
        const host = document.body.createDiv({ cls: 'test-pasted-mixed-render' });
        await MarkdownRenderer.render(app, cm.state.doc.toString(), host, view.file.path, plugin);
        return {
          path: view.file.path,
          tags: index.targets.filter((target: any) => target.kind === 'equation').map((target: any) => target.label),
          references: index.references.map((ref: any) => ({ raw: index.source.slice(ref.from, ref.to), label: ref.label, note: ref.noteName ?? null })),
          destinations: destinations.map((match: any) => match.path),
          math: host.querySelectorAll('mjx-container').length,
          mathErrors: host.querySelectorAll('mjx-merror, [data-mjx-error]').length,
          code: [...host.querySelectorAll('code')].map(code => code.textContent),
        };
      });
      expect(pasted).toEqual({
        path: 'Physics/Pasted Copy.md', tags: ['2.1.Gauss'],
        references: [
          { raw: '@{1.1.b}', label: '1.1.b', note: null },
          { raw: '@{第二章}{1.1.Gauss}', label: '1.1.Gauss', note: '第二章' },
        ],
        destinations: ['Physics/第二章.md'], math: 2, mathErrors: 0, code: ['@{1.1.b}', '$z+1$'],
      });
      expect(await page.evaluate(path => window.lab.files.get(path).source, original.path)).toBe(original.source);
      expect(await page.evaluate(() => window.lab.files.get('Physics/Copy Chapter.md').source)).toBe(original.remote);
    }
  });
}

test('a cross-page remote selection restores mixed source exactly across real wheel loading', async ({ page }) => {
  test.setTimeout(45000);
  const { card, original } = await prepare(page, true, true);
  await page.addStyleTag({ content: `
    .reflo-preview.has-context { height: 390px !important; }
    .reflo-preview-context { flex: 0 0 280px !important; height: 280px !important; }
    .reflo-preview-context p { font-size: 12px; line-height: 18px; margin: 5px 0; }
  ` });
  await card.getByRole('button', { name: '展开上下文', exact: true }).click();
  const reader = card.locator('.reflo-preview-context');
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  const start = await markerPoint(reader, 'BEGIN'), view = (await reader.boundingBox())!;
  const edge = { x: start.x + 40, y: view.y + view.height - 20 };
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(start.x, start.y + 14, { steps: 2 });
  await page.mouse.move(edge.x, edge.y, { steps: 6 });
  let ended = false;
  for (let step = 0; step < 30; step++) {
    const lastParagraph = reader.locator('p').filter({ hasText: 'END_MARK OMIT_AFTER' });
    if (await lastParagraph.count()) {
      const end = await markerPoint(reader, 'END_MARK', true);
      if (end.y > view.y + 10 && end.y < view.y + view.height - 10) {
        await page.mouse.move(end.x, end.y, { steps: 8 }); ended = true; break;
      }
    }
    await page.mouse.wheel(0, 120);
    await expect(reader).not.toHaveAttribute('aria-busy', 'true');
    await page.evaluate(async () => { for (let i = 0; i < 2; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
    await page.mouse.move(edge.x + step % 2, edge.y, { steps: 2 });
  }
  await page.mouse.up(); expect(ended).toBe(true);
  expect(await reader.evaluate(el => {
    const selection = el.ownerDocument.getSelection();
    const anchor = selection?.anchorNode?.parentElement?.closest('.reflo-context-page');
    const focus = selection?.focusNode?.parentElement?.closest('.reflo-context-page');
    return Boolean(anchor && focus && anchor !== focus && el.contains(anchor) && el.contains(focus));
  })).toBe(true);
  expectSourceCopy(await clipboard(page), true);
  expect(await unchanged(page)).toEqual(original);
  await card.getByRole('button', { name: '关闭预览', exact: true }).click();
});

test('clicking a formula-only preview copies its complete original group and tags even when the display is focused', async ({ page }) => {
  const multi = readFileSync(new URL('../fixtures/multi-tag.tex', import.meta.url), 'utf8').replace(/\r\n/g, '\n').trim();
  for (const sample of [
    { label: 'single.1', raw: '$$\\frac{a}{b}\\tag{single.1}$$', focused: false },
    { label: '2.1.36', raw: `$$\n${multi}\n$$`, focused: true },
  ]) {
    await page.goto('/'); await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    await page.addStyleTag({ content: 'body { user-select: none; -webkit-user-select: none; }' });
    await page.evaluate(({ label, raw }) => {
      const { cm, replace } = window.lab;
      replace(0, cm.state.doc.length, `# Source\n\nSee @{${label}}.\n\n${raw}\n`);
      cm.dispatch({ selection: { anchor: 0 } }); cm.scrollDOM.scrollTop = 0; cm.focus();
    }, sample);
    const original = await unchanged(page);
    await page.getByRole('button', { name: `（式 ${sample.label}）`, exact: true }).hover();
    const card = page.locator('.reflo-preview'), math = card.locator('.reflo-preview-body mjx-container');
    await expect(math).toHaveCount(1); await expect(card.locator('mjx-merror')).toHaveCount(0);
    if (sample.focused) {
      await expect(card.getByRole('button', { name: '展开完整公式组', exact: true })).toHaveCount(0);
      await expect(card.locator('mjx-assistive-mml')).toContainText('省略');
      await expect(card.locator('mjx-assistive-mml')).not.toContainText('2.1.35');
    }
    // A real click selects the mathematical atom even when CHTML glyphs have
    // no selectable text nodes. The test installs no synthetic selection.
    await math.click({ position: { x: 20, y: 20 } });
    expect(await page.evaluate(() => document.getSelection()?.isCollapsed)).toBe(false);
    const copied = await clipboard(page);
    expect(copied).toBe(sample.raw);
    if (sample.focused) {
      for (const tag of ['2.1.34', '2.1.35', '2.1.36']) expect(copied).toContain(`\\tag{${tag}}`);
      expect(copied).not.toContain('省略');
    }
    expect(await unchanged(page)).toEqual(original);
    await card.getByRole('button', { name: '关闭预览', exact: true }).click();
  }
});

test('partial selections of identical reference labels copy the correct whole token and exact neighboring boundaries copy no token', async ({ page }) => {
  const source = '# Destination\n\n## Mixed copy\n\nLEFT @{1.1.b} MIDDLE @{第二章}{1.1.b} RIGHT\n\n## Targets\n\n$$q=1\\tag{1.1.b}$$';
  const { card, original } = await prepare(page, true, false, source);
  await card.getByRole('button', { name: '展开上下文', exact: true }).click();
  const reader = card.locator('.reflo-preview-context');
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  const references = reader.locator('.reflo-copy-reference').filter({ hasText: '（式 1.1.b）' });
  await expect(references).toHaveCount(2);
  for (const [index, raw] of ['@{1.1.b}', '@{第二章}{1.1.b}'].entries()) {
    const atom = references.nth(index);
    const start = await markerPoint(atom, '1.1'), end = await markerPoint(atom, '1.1', true);
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 8 }); await page.mouse.up();
    expect(await page.evaluate(() => document.getSelection()?.toString())).toBe('1.1');
    expect(await clipboard(page)).toBe(raw);
  }
  // Exact touching boundaries are difficult to hit to a subpixel with a mouse.
  // Install only these boundary ranges, then still use real Ctrl+C/clipboard.
  await references.first().evaluate(atom => {
    const previous = atom.previousSibling!;
    const range = atom.ownerDocument.createRange(); range.setStart(previous, 0); range.setEndBefore(atom);
    const selection = atom.ownerDocument.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  });
  expect((await clipboard(page)).trim()).toBe('LEFT');
  await reader.evaluate(el => {
    const atoms = el.querySelectorAll('.reflo-copy-reference');
    const range = el.ownerDocument.createRange(); range.setStartAfter(atoms[0]); range.setEndBefore(atoms[1]);
    const selection = el.ownerDocument.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  });
  expect((await clipboard(page)).trim()).toBe('MIDDLE');
  expect(await unchanged(page)).toEqual(original);
  await card.getByRole('button', { name: '关闭预览', exact: true }).click();
});
