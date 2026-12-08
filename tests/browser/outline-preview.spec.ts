import { test, expect, type Locator, type Page } from '@playwright/test';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

const outlineSource = [
  '# Notebook A', '', 'SOURCE_UNCHANGED', '',
  '## 第一部分', '', '### 相同标题', '', 'FIRST_MATCH first branch body.', '',
  '## 第二部分', '', '### 相同标题', '',
  'DROP COPY_START $x+1$ and @{1.2} COPY_END OMIT', '',
  '#### 子章节', '', 'SECOND_CHILD belongs to the second occurrence.', '',
  '### 相同标题', '', 'THIRD_MATCH same parent, later heading.', '',
  '## 公式', '', '$$y=x+1\\tag{1.2}$$', '',
  ...Array.from({ length: 28 }, (_, i) => `## Later ${i}\n\nLater body ${i}.\n`),
].join('\n');

async function sourceState(page: Page) {
  return page.evaluate(() => ({
    source: window.lab.cm.state.doc.toString(), cursor: window.lab.cm.state.selection.toJSON(),
    scroll: window.lab.cm.scrollDOM.scrollTop, file: window.lab.app.workspace.getActiveFile().path,
    leaves: window.lab.leaves.length, buoys: window.lab.plugin.returnPoints().map((point: any) => point.id),
  }));
}

async function setupOutline(page: Page, options: { mobile?: boolean; cached?: boolean; virtualFirst?: boolean; keymap?: boolean } = {}) {
  await page.goto(options.mobile ? '/?mobile' : '/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.addStyleTag({ content: `
    body { user-select: none; -webkit-user-select: none; }
    #editor { width: calc(100vw - 350px); margin-left: 24px; }
    .test-outline-leaf { position: fixed; top: 65px; right: 16px; width: 285px; height: 680px; background: white; border: 1px solid #ccc; }
    .test-outline-leaf .view-content { height: 100%; overflow: auto; padding: 8px; }
    .test-outline-leaf .tree-item-self { display: flex; align-items: center; min-height: 30px; gap: 5px; }
    .test-outline-leaf .tree-item-inner { flex: 1 1 auto; min-width: 0; }
    .test-outline-leaf .tree-item-icon { flex: 0 0 12px; cursor: pointer; }
    .test-outline-leaf .tree-item-children { padding-left: 10px; }
    .test-outline-leaf .tree-item-children[hidden] { display: none; }
  ` });
  await page.evaluate(async ({ source, cached, virtualFirst, keymap }) => {
    const { cm, replace, plugin, app, MarkdownRenderer } = window.lab;
    replace(0, cm.state.doc.length, source);
    cm.dispatch({ selection: { anchor: 0 } }); cm.scrollDOM.scrollTop = 0; cm.focus();
    plugin.settings.hoverDelay = 40;
    if (keymap) {
      // Obsidian Keymap runs on window capture, before a focused outline
      // button's DOM keydown handlers. Model that ordering for this test only.
      const base: any = { keys: [], parent: undefined };
      const control: any = { scopes: [base], nativeKeys: [], pushes: 0, pops: 0 };
      app.scope = base;
      app.keymap = {
        pushScope(scope: any) { control.scopes.push(scope); control.pushes++; },
        popScope(scope: any) {
          const at = control.scopes.lastIndexOf(scope);
          if (at >= 0) { control.scopes.splice(at, 1); control.pops++; }
        },
      };
      base.keys.push({ scope: base, key: null, modifiers: '', func: (event: KeyboardEvent) => {
        if (!(event.target instanceof Element) || !event.target.closest('.test-outline-leaf')) return;
        if (!['Enter', ' ', 'ArrowDown'].includes(event.key)) return;
        control.nativeKeys.push(event.key);
        if (event.key !== 'ArrowDown') (event.target.closest('.tree-item-self') as HTMLElement)?.click();
        return false;
      } });
      const normalizeKey = (key: string) => key === 'Space' || key === 'Spacebar' ? ' ' : key;
      window.addEventListener('keydown', event => {
        const modifiers = [event.ctrlKey ? 'Ctrl' : '', event.metaKey ? 'Meta' : '', event.altKey ? 'Alt' : '', event.shiftKey ? 'Shift' : ''].filter(Boolean).sort().join(',');
        for (let scope = control.scopes.at(-1); scope; scope = scope.parent) for (const handler of [...scope.keys]) {
          const expected = handler.modifiers?.split(',').map((value: string) => value === 'Mod' ? 'Ctrl' : value).sort().join(',');
          if (handler.modifiers !== null && expected !== modifiers) continue;
          if (handler.key !== null && normalizeKey(handler.key) !== normalizeKey(event.key)) continue;
          if (handler.func(event, { key: event.key, vkey: event.key, modifiers }) === false) {
            event.preventDefault(); event.stopImmediatePropagation(); return;
          }
        }
      }, { capture: true });
      window.lab.outlineKeymap = control;
    }
    const render = MarkdownRenderer.render;
    MarkdownRenderer.render = async function (...args: any[]) {
      await render.apply(this, args);
      const el = args[2] as HTMLElement;
      if (!el.classList.contains('reflo-preview-body') || el.closest('.reflo-context-page')) return;
      const index = await plugin.getIndex(args[3]);
      const at = Math.max(0, index.source.indexOf(args[1]));
      const lineStart = index.source.slice(0, at).split('\n').length - 1;
      for (const process of plugin.processors) await process(el, { sourcePath: args[3], getSectionInfo: () => ({ lineStart }) });
    };
    const container = document.body.createDiv({ cls: 'workspace-leaf test-outline-leaf' });
    const leafContent = container.createDiv({ cls: 'workspace-leaf-content', attr: { 'data-type': 'outline' } });
    leafContent.style.height = '100%';
    const contentEl = leafContent.createDiv({ cls: 'view-content' });
    const outline = contentEl.createDiv({ cls: 'outline' });
    const outlineView: any = { containerEl: leafContent, contentEl, file: window.lab.view.file, getViewType: () => 'outline' };
    const outlineLeaf: any = { view: outlineView }; outlineView.leaf = outlineLeaf;
    const originalLeaves = app.workspace.getLeavesOfType.bind(app.workspace);
    app.workspace.getLeavesOfType = (type: string) => type === 'outline' ? [outlineLeaf] : originalLeaves(type);
    const control: any = { container, contentEl, outline, view: outlineView, leaf: outlineLeaf, clicks: 0, collapses: 0, clickedFrom: -1 };
    const draw = async () => {
      outline.replaceChildren(); outlineView.file = window.lab.view.file;
      // Core Outline remains alive after this plugin unloads. Model its own
      // ATX-heading cache for these fixtures instead of asking the disposed
      // plugin for an index (getIndex correctly returns undefined then).
      const headings: Array<{ label: string; level: number; from: number; line: number; focus: { to: number } }> = [];
      let offset = 0;
      for (const [line, text] of cm.state.doc.toString().split('\n').entries()) {
        const match = /^(#{1,6})\s+(.+)$/.exec(text);
        if (match) headings.push({ label: match[2], level: match[1].length, from: offset, line, focus: { to: offset + text.length } });
        offset += text.length + 1;
      }
      const entries: any[] = [], stack: any[] = [];
      for (const heading of headings) {
        while (stack.length && stack.at(-1).heading.level >= heading.level) stack.pop();
        const parent = stack.at(-1);
        const itemEl = (parent?.childrenEl ?? outline).createDiv({ cls: 'tree-item' });
        const selfEl = itemEl.createDiv({ cls: 'tree-item-self is-clickable' });
        const icon = selfEl.createDiv({ cls: 'tree-item-icon collapse-icon', text: '›', attr: { 'aria-label': `折叠 ${heading.label}` } });
        const innerEl = selfEl.createDiv({ cls: 'tree-item-inner', text: heading.label });
        const childrenEl = itemEl.createDiv({ cls: 'tree-item-children' });
        const entry = { itemEl, selfEl, innerEl, childrenEl, parent,
          heading: { heading: heading.label, level: heading.level,
            position: { start: { offset: heading.from, line: heading.line, col: 0 }, end: { offset: heading.focus.to, line: heading.line, col: heading.focus.to - heading.from } } } };
        entries.push(entry); stack.push(entry);
        icon.addEventListener('click', event => { event.stopPropagation(); control.collapses++; childrenEl.hidden = !childrenEl.hidden; itemEl.classList.toggle('is-collapsed', childrenEl.hidden); });
        selfEl.addEventListener('click', () => {
          control.clicks++; control.clickedFrom = heading.from;
          cm.dispatch({ selection: { anchor: heading.from }, effects: window.lab.EditorView.scrollIntoView(heading.from, { y: 'center' }) });
        });
      }
      if (cached) outlineView.cachedHeadingDom = entries;
      else delete outlineView.cachedHeadingDom;
      control.entries = entries;
      if (virtualFirst) entries.find(entry => entry.heading.heading === '相同标题')!.itemEl.remove();
      window.lab.emit('layout-change');
    };
    control.draw = draw; window.lab.outlineFixture = control;
    const other = document.body.createDiv({ cls: 'workspace-leaf-content test-other-tree', attr: { 'data-type': 'file-explorer' } });
    other.createDiv({ cls: 'tree-item-self' }).createDiv({ cls: 'tree-item-inner', text: 'Not an outline heading' });
    await draw(); await plugin.saveSettings();
  }, { source: outlineSource, cached: options.cached !== false, virtualFirst: options.virtualFirst ?? false, keymap: options.keymap ?? false });
  if (!options.mobile) await expect(page.locator('.outline .reflo-outline-trigger').first()).toBeAttached();
  return page.locator('.test-outline-leaf .outline');
}

function title(page: Page, label: string, occurrence = 0) {
  return page.locator('.test-outline-leaf .tree-item-inner').filter({ hasText: new RegExp(`^${label}$`) }).nth(occurrence);
}
function dot(page: Page, label: string, occurrence = 0) { return title(page, label, occurrence).locator('..').locator('.reflo-outline-trigger'); }

async function point(root: Locator, marker: string, after = false) {
  return root.evaluate((el, { marker, after }) => {
    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT); let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = node as Text, at = text.data.indexOf(marker);
      if (at < 0 || text.parentElement?.closest('mjx-container')) continue;
      const offset = at + (after ? marker.length - 1 : 0);
      const range = el.ownerDocument.createRange(); range.setStart(text, offset); range.setEnd(text, offset + 1);
      const box = range.getBoundingClientRect(); return { x: after ? box.right - 1 : box.left + 1, y: box.top + box.height / 2 };
    }
    throw new Error(`Missing selection marker ${marker}`);
  }, { marker, after });
}

test('outline title hover, scrolling, collapse and ordinary title clicks preserve native behavior', async ({ page }) => {
  await setupOutline(page);
  const original = await sourceState(page);
  await expect(page.locator('.test-other-tree .reflo-outline-trigger')).toHaveCount(0);
  await expect(dot(page, '相同标题', 1)).toHaveAccessibleName('预览章节：相同标题');
  await expect(dot(page, '相同标题', 1)).not.toHaveAttribute('title');
  await title(page, '相同标题', 1).hover(); await page.waitForTimeout(150);
  await expect(page.locator('.reflo-preview')).toHaveCount(0);
  expect(await sourceState(page)).toEqual(original);
  const scroller = page.locator('.test-outline-leaf .view-content');
  await scroller.hover({ position: { x: 35, y: 300 } }); await page.mouse.wheel(0, 360);
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
  await expect(page.locator('.reflo-preview')).toHaveCount(0);
  await scroller.evaluate(el => { el.scrollTop = 0; });
  const collapse = title(page, '第二部分').locator('..').locator('.collapse-icon');
  await collapse.click();
  expect(await page.evaluate(() => window.lab.outlineFixture.collapses)).toBe(1);
  await expect(title(page, '子章节')).toBeHidden();
  await expect(page.locator('.reflo-preview')).toHaveCount(0);
  await collapse.click(); await expect(title(page, '子章节')).toBeVisible();
  await title(page, '相同标题', 1).click();
  expect(await page.evaluate(() => window.lab.outlineFixture.clicks)).toBe(1);
  expect(await page.evaluate(() => window.lab.cm.state.selection.main.head)).toBe(await page.evaluate(() => window.lab.outlineFixture.clickedFrom));
  await expect(page.locator('.reflo-preview')).toHaveCount(0);
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
  expect(await page.evaluate(() => window.lab.cm.state.doc.toString())).toBe(original.source);
});

test('pending outline previews cancel on dot exit or stationary-pointer scrolling, while an open preview survives the same-row route toward the note', async ({ page }) => {
  await setupOutline(page);
  await page.evaluate(() => { window.lab.plugin.settings.hoverDelay = 300; });
  const original = await sourceState(page), trigger = dot(page, '相同标题', 1);
  const row = title(page, '相同标题', 1).locator('..');
  const scroller = page.locator('.test-outline-leaf .view-content');
  // Briefly passing the dot is not an invitation to open from the title itself.
  await trigger.hover(); await title(page, '相同标题', 1).hover();
  await page.waitForTimeout(450); await expect(page.locator('.reflo-preview')).toHaveCount(0);
  // Keep the pointer still after the wheel. Newly passing rows must not restart
  // a hover request just because their dots move under that stationary pointer.
  await trigger.hover(); await page.mouse.wheel(0, 210);
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
  await page.waitForTimeout(450); await expect(page.locator('.reflo-preview')).toHaveCount(0);
  const resumedHeading = await page.evaluate(() => {
    const fixture = window.lab.outlineFixture, view = fixture.contentEl.getBoundingClientRect();
    return fixture.entries.find((entry: any) => {
      const box = entry.selfEl.getBoundingClientRect();
      return entry.heading.heading.startsWith('Later ') && box.top > view.top + 10 && box.bottom < view.bottom - 10;
    }).heading.heading as string;
  });
  await page.mouse.move(15, 15); await dot(page, resumedHeading).hover();
  await expect(page.locator('.reflo-preview-body')).toContainText(`Later body ${resumedHeading.slice('Later '.length)}.`);
  await page.locator('.reflo-preview').getByRole('button', { name: '关闭预览', exact: true }).click();
  await page.mouse.move(15, 15); await scroller.evaluate(el => { el.scrollTop = 0; });
  await trigger.hover();
  const card = page.locator('.reflo-preview');
  await expect(card).toBeVisible(); await expect(card.locator('.reflo-preview-body')).toContainText('COPY_START');
  const paneBox = (await page.locator('.test-outline-leaf').boundingBox())!;
  const cardBox = (await card.boundingBox())!;
  expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(paneBox.x + 2);
  const rowBox = (await row.boundingBox())!, dotBox = (await trigger.boundingBox())!;
  const y = rowBox.y + rowBox.height / 2, fromX = dotBox.x + dotBox.width / 2, toX = rowBox.x + 3;
  // Spend longer than the usual 280ms close grace period inside this same row.
  for (let step = 1; step <= 5; step++) {
    await page.mouse.move(fromX + (toX - fromX) * step / 5, y);
    await page.waitForTimeout(70); await expect(card).toBeVisible();
  }
  const entryY = Math.max(cardBox.y + 20, Math.min(y, cardBox.y + cardBox.height - 20));
  await page.mouse.move(cardBox.x + cardBox.width - 20, entryY, { steps: 4 });
  await page.waitForTimeout(350); await expect(card).toBeVisible();
  expect(await sourceState(page)).toEqual(original);
  expect(await page.evaluate(() => window.lab.outlineFixture.clicks)).toBe(0);
});

test('the shared preview jump action reaches the exact second duplicate heading and its buoy restores the original position', async ({ page }) => {
  await setupOutline(page, { virtualFirst: true });
  const original = await sourceState(page);
  const expected = await page.evaluate(async () => (await window.lab.index()).headings.filter((heading: any) => heading.label === '相同标题')[1].focus.from);
  await dot(page, '相同标题').hover();
  const card = page.locator('.reflo-preview');
  await expect(card.locator('.reflo-preview-body')).toContainText('COPY_START');
  await card.getByRole('button', { name: '跳到原文并留下返回浮标', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.lab.cm.state.selection.main.head)).toBe(expected);
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe(original.file);
  expect(await page.evaluate(() => window.lab.leaves.length)).toBe(original.leaves);
  expect(await page.evaluate(() => window.lab.outlineFixture.clicks)).toBe(0);
  await expect.poll(() => page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(1);
  await page.locator('.reflo-buoy-go:visible').click();
  await expect.poll(() => sourceState(page)).toEqual(original);
});

test('only the outline dot opens an exact duplicate-heading preview whose mixed content can be selected and really copied', async ({ page }) => {
  await setupOutline(page);
  const original = await sourceState(page);
  await dot(page, '相同标题', 1).hover();
  const card = page.locator('.reflo-preview'), body = card.locator('.reflo-preview-body');
  await expect(body).toContainText('COPY_START'); await expect(body).toContainText('SECOND_CHILD');
  await expect(body).not.toContainText('FIRST_MATCH'); await expect(body).not.toContainText('THIRD_MATCH');
  await expect(body.locator('mjx-container')).toHaveCount(1);
  await expect(body.locator('button.reflo-reference')).toHaveCount(1);
  await card.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)).then(() => undefined));
  const start = await point(body, 'COPY_START'), end = await point(body, 'COPY_END', true);
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 }); await page.mouse.up();
  expect(await page.evaluate(() => document.getSelection()?.toString())).toContain('COPY_START');
  await page.evaluate(() => navigator.clipboard.writeText('__outline_copy_sentinel__'));
  await page.keyboard.press('Control+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('COPY_START $x+1$ and @{1.2} COPY_END');
  expect(await sourceState(page)).toEqual(original);
  expect(await page.evaluate(() => window.lab.outlineFixture.clicks)).toBe(0);
  await card.getByRole('button', { name: '关闭预览', exact: true }).click();
  for (const [occurrence, marker] of [[0, 'FIRST_MATCH'], [2, 'THIRD_MATCH']] as const) {
    await dot(page, '相同标题', occurrence).hover();
    await expect(page.locator('.reflo-preview-body')).toContainText(marker);
    await page.locator('.reflo-preview').getByRole('button', { name: '关闭预览', exact: true }).click();
  }
  expect(await sourceState(page)).toEqual(original);
});

test('virtualized outlines use cached offsets when the first visible duplicate is actually the second heading', async ({ page }) => {
  await setupOutline(page, { virtualFirst: true });
  await expect(page.locator('.test-outline-leaf .tree-item-inner').filter({ hasText: /^相同标题$/ })).toHaveCount(2);
  await dot(page, '相同标题').hover();
  await expect(page.locator('.reflo-preview-body')).toContainText('COPY_START');
  await expect(page.locator('.reflo-preview-body')).not.toContainText('FIRST_MATCH');
});

test('DOM-only outline hierarchy and keyboard activation disambiguate repeated titles without navigating', async ({ page }) => {
  await setupOutline(page, { cached: false });
  const original = await sourceState(page), trigger = dot(page, '相同标题', 1);
  await trigger.focus(); await page.waitForTimeout(150);
  await expect(page.locator('.reflo-preview')).toHaveCount(0);
  await trigger.press('Enter');
  await expect(page.locator('.reflo-preview-body')).toContainText('COPY_START');
  await page.keyboard.press('Escape'); await expect(page.locator('.reflo-preview')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Space'); await expect(page.locator('.reflo-preview-body')).toContainText('COPY_START');
  expect(await page.evaluate(() => window.lab.outlineFixture.clicks)).toBe(0);
  expect(await sourceState(page)).toEqual(original);
});

test('a focused outline dot uses the top Keymap Scope before window-capture native navigation and restores it on blur or unload', async ({ page }) => {
  await setupOutline(page, { keymap: true });
  const original = await sourceState(page), trigger = dot(page, '相同标题', 1);
  const scopes = () => page.evaluate(() => window.lab.outlineKeymap.scopes.length);
  expect(await scopes()).toBe(1);
  await trigger.focus(); await expect.poll(scopes).toBe(2);
  await page.keyboard.press('Enter');
  await expect(page.locator('.reflo-preview-body')).toContainText('COPY_START');
  await expect.poll(scopes).toBe(1); // Keyboard focus has entered the preview.
  expect(await page.evaluate(() => window.lab.outlineKeymap.nativeKeys)).toEqual([]);
  expect(await sourceState(page)).toEqual(original);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused(); await expect.poll(scopes).toBe(2);
  await page.keyboard.press('Space');
  await expect(page.locator('.reflo-preview-body')).toContainText('COPY_START');
  await expect.poll(scopes).toBe(1);
  expect(await page.evaluate(() => window.lab.outlineKeymap.nativeKeys)).toEqual([]);
  expect(await sourceState(page)).toEqual(original);
  await page.locator('.reflo-preview').getByRole('button', { name: '关闭预览', exact: true }).click();

  await trigger.focus(); await expect.poll(scopes).toBe(2);
  await page.evaluate(() => window.lab.cm.focus()); await expect.poll(scopes).toBe(1);
  // The base capture handler is active and would have navigated if the new
  // scope had not intercepted Enter/Space before the button's DOM listeners.
  const nativeTitle = title(page, '相同标题', 0);
  await nativeTitle.evaluate(el => { (el as HTMLElement).tabIndex = 0; });
  await nativeTitle.focus(); await page.keyboard.press('Enter');
  expect(await page.evaluate(() => window.lab.outlineKeymap.nativeKeys)).toEqual(['Enter']);
  expect(await page.evaluate(() => window.lab.outlineFixture.clicks)).toBe(1);
  await expect(page.locator('.reflo-preview')).toHaveCount(0);
  await trigger.focus(); await expect.poll(scopes).toBe(2);
  await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => window.lab.outlineKeymap.nativeKeys)).toEqual(['Enter', 'ArrowDown']);

  await page.evaluate(() => { window.lab.plugin.onunload(); window.lab.plugin.unload(); });
  await expect.poll(scopes).toBe(1);
  const lifecycle = await page.evaluate(() => ({ pushes: window.lab.outlineKeymap.pushes, pops: window.lab.outlineKeymap.pops }));
  expect(lifecycle.pushes).toBeGreaterThan(0); expect(lifecycle.pops).toBe(lifecycle.pushes);
  await expect(page.locator('.reflo-outline-trigger,.reflo-preview')).toHaveCount(0);
  await nativeTitle.focus(); await page.keyboard.press('Space');
  expect(await page.evaluate(() => window.lab.outlineKeymap.nativeKeys)).toEqual(['Enter', 'ArrowDown', ' ']);
  expect(await page.evaluate(() => window.lab.outlineFixture.clicks)).toBe(2);
});

test('note changes, outline redraws, disabling and unload retire old triggers without duplicate injection', async ({ page }) => {
  await setupOutline(page);
  await dot(page, '相同标题', 1).hover(); await expect(page.locator('.reflo-preview')).toBeVisible();
  await page.evaluate(async () => {
    window.lab.oldOutlineTrigger = document.querySelector('.reflo-outline-trigger');
    window.lab.addFile('Switched.md', '# Notebook B\n\n## 新章节\n\nSWITCHED_BODY $b^2$.');
    await window.lab.openFile('Switched.md');
    window.lab.emit('active-leaf-change', window.lab.leaf);
    await window.lab.outlineFixture.draw();
  });
  await expect(page.locator('.reflo-preview')).toHaveCount(0);
  await expect(page.locator('.outline .reflo-outline-trigger')).toHaveCount(2);
  await dot(page, '新章节').hover(); await expect(page.locator('.reflo-preview-body')).toContainText('SWITCHED_BODY');
  await page.locator('.reflo-preview').getByRole('button', { name: '关闭预览', exact: true }).click();
  // Native Outline may rewrite a row's children while keeping its selfEl and
  // cachedHeadingDom entry. Observe that replacement without a layout event.
  await page.evaluate(() => {
    const entry = window.lab.outlineFixture.entries.find((item: any) => item.heading.heading === '新章节');
    const icon = entry.selfEl.querySelector('.collapse-icon');
    entry.selfEl.replaceChildren(icon, entry.innerEl);
  });
  await expect(dot(page, '新章节')).toHaveCount(1);
  await dot(page, '新章节').hover(); await expect(page.locator('.reflo-preview-body')).toContainText('SWITCHED_BODY');
  await page.locator('.reflo-preview').getByRole('button', { name: '关闭预览', exact: true }).click();
  await page.evaluate(async () => { for (let i = 0; i < 3; i++) await window.lab.outlineFixture.draw(); });
  await expect(page.locator('.outline .reflo-outline-trigger')).toHaveCount(2);
  expect(await page.evaluate(() => window.lab.oldOutlineTrigger.isConnected)).toBe(false);
  await page.evaluate(async () => { window.lab.plugin.settings.headingLinks = false; await window.lab.plugin.saveSettings(); });
  await expect(page.locator('.outline .reflo-outline-trigger')).toHaveCount(0);
  await page.evaluate(async () => { window.lab.plugin.settings.headingLinks = true; await window.lab.plugin.saveSettings(); });
  await expect(page.locator('.outline .reflo-outline-trigger')).toHaveCount(2);
  await page.evaluate(() => { window.lab.plugin.onunload(); window.lab.plugin.unload(); });
  await expect(page.locator('.reflo-outline-trigger,.reflo-preview,.reflo-outline-pane')).toHaveCount(0);
  await page.evaluate(async () => {
    await window.lab.outlineFixture.draw();
    window.lab.oldOutlineTrigger.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
  });
  await page.waitForTimeout(150);
  await expect(page.locator('.reflo-outline-trigger,.reflo-preview')).toHaveCount(0);
});

test('mobile outlines keep native rows and have no desktop preview dots', async ({ page }) => {
  await setupOutline(page, { mobile: true });
  await expect(page.locator('.reflo-outline-trigger,.reflo-outline-pane')).toHaveCount(0);
  await title(page, '相同标题', 1).hover(); await page.waitForTimeout(150);
  await expect(page.locator('.reflo-preview')).toHaveCount(0);
  await title(page, '相同标题', 1).click();
  expect(await page.evaluate(() => window.lab.outlineFixture.clicks)).toBe(1);
});
