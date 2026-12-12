import { test, expect, type Locator, type Page } from '@playwright/test';

const sectionParagraphs = (prefix: string, count: number) => Array.from({ length: count }, (_, i) =>
  `${prefix} ${i + 1}：` + '这一段保留教材里的连续推导，预览阅读时原笔记位置应保持不变。'.repeat(5)).join('\n\n');
const sectionNote = [
  '# 教材', '', '## 前一章节', '', '前一章节起点', '', sectionParagraphs('前一章节正文', 24), '',
  '紧邻目标章节的真实前文', '', '## 目标章节', '', '目标章节开头正文', '',
  sectionParagraphs('目标章节正文', 16), '', '### 子章节', '', '紧凑预览保留的子章节正文', '',
  '## 后一章节', '', '后一章节开头正文', '', sectionParagraphs('后一章节正文', 20), '', '后一章节终点', ''
].join('\n');

async function seedSectionContext(page: Page, remote = false) {
  await page.evaluate(({ note, remote }) => {
    const { cm, replace, addFile } = window.lab;
    if (remote) {
      addFile('Physics/原子物理学.md', note);
      replace(0, cm.state.doc.length, '# 来源笔记\n\n参见 [[原子物理学#目标章节|章节上下文]]。\n\n来源正文。');
    } else replace(0, cm.state.doc.length, '# 来源笔记\n\n参见 [[#目标章节|章节上下文]]。\n\n' + note);
    cm.dispatch({ selection: { anchor: 0 } }); cm.scrollDOM.scrollTop = 0;
  }, { note: sectionNote, remote });
}

async function originState(page: Page) {
  return page.evaluate(() => ({
    activePath: window.lab.app.workspace.getActiveFile().path,
    source: window.lab.cm.state.doc.toString(), cursor: window.lab.cm.state.selection.main.head,
    scroll: window.lab.cm.scrollDOM.scrollTop,
    readingScroll: document.querySelector('.test-reading')?.scrollTop,
    leaves: window.lab.leaves.map((leaf: any) => leaf.view.file.path),
    buoys: window.lab.plugin.returnPoints().map((point: any) => point.id),
  }));
}

async function expectHeadingAnchor(reader: Locator, source: string) {
  await expect(reader).toBeVisible(); await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  const target = reader.locator('.reflo-context-target');
  const offset = source.indexOf('## 目标章节');
  await expect(target).toHaveAttribute('data-from', String(offset));
  await expect(target).toHaveAttribute('data-to', String(offset + '## 目标章节'.length));
  await expect(target).toHaveText('目标章节');
  await expect(reader.getByRole('heading', { name: '目标章节', exact: true })).toHaveCount(1);
  await expect(reader.getByText('目标章节开头正文', { exact: true })).toHaveCount(1);
  // The real preceding paragraph must be visible above the anchored heading,
  // not merely present somewhere in an offscreen page or the compact section.
  await expect.poll(() => reader.evaluate(el => {
    const heading = el.querySelector('.reflo-context-target h2');
    const previous = [...el.querySelectorAll('p')].find(p => p.textContent === '紧邻目标章节的真实前文');
    if (!heading || !previous) return false;
    const view = el.getBoundingClientRect(), h = heading.getBoundingClientRect(), p = previous.getBoundingClientRect();
    return h.top >= view.top && h.bottom <= view.bottom && p.bottom > view.top && p.top < h.top && p.bottom <= h.top;
  })).toBe(true);
}

async function readTo(reader: Locator, text: string, direction: 'before' | 'after') {
  for (let i = 0; i < 45; i++) {
    await expect(reader).not.toHaveAttribute('aria-busy', 'true');
    expect(await reader.locator('.reflo-context-page').count()).toBeLessThanOrEqual(7);
    expect(await reader.getByRole('heading', { name: '目标章节', exact: true }).count()).toBeLessThanOrEqual(1);
    if ((await reader.textContent())?.includes(text)) return;
    const previous = await reader.getAttribute(direction === 'before' ? 'data-context-from' : 'data-context-to');
    await reader.evaluate((el, direction) => { el.scrollTop = direction === 'before' ? 0 : el.scrollHeight; }, direction);
    await expect.poll(async () => (await reader.textContent())?.includes(text)
      || (await reader.getAttribute(direction === 'before' ? 'data-context-from' : 'data-context-to')) !== previous).toBeTruthy();
  }
  throw new Error(`Did not read ${direction} to ${text}`);
}

async function expectCompactSection(popup: Locator) {
  await expect(popup.locator(':scope > .reflo-preview-body')).toContainText('目标章节开头正文');
  await expect(popup.locator(':scope > .reflo-preview-body')).toContainText('紧凑预览保留的子章节正文');
  await expect(popup).not.toContainText('紧邻目标章节的真实前文');
  await expect(popup).not.toContainText('后一章节开头正文');
  await expect(popup.locator('.reflo-context-page,.reflo-context-target')).toHaveCount(0);
}

async function seed(page: any) {
  await page.evaluate(() => {
    const { cm, replace, addFile } = window.lab;
    replace(0, cm.state.doc.length, '# Reading\n\n看 [[B#Energy|能量章节]] 或 [[#Local|本节]]。\n\n'
      + '普通文字\n\n'.repeat(45) + '## Local\nLocal body\n### Child\nChild body\n## End\nOutside');
    addFile('B.md', '# B\n\n开头\n\n## Energy\nEnergy body\n\n$$E=mc^2$$\n\n[[C#Result|继续到 C]]\n\n'
      + '### Details\nDetails body\n## Other\nExcluded from preview');
    addFile('C.md', '# C\n\n## Result\nFinal body');
  });
}
test.beforeEach(async ({ page }) => {
  await page.goto('/'); await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await seed(page);
});

test('native Live Preview heading hover uses section bounds and suppresses a second hover', async ({ page }) => {
  await page.evaluate(() => {
    (window as any).nativeHover = 0;
    document.addEventListener('mouseover', e => { if ((e.target as Element).closest('.cm-hmd-internal-link')) (window as any).nativeHover++; });
  });
  await page.locator('.cm-hmd-internal-link').filter({ hasText: '能量章节' }).hover();
  const popup = page.locator('.reflo-preview');
  await expect(popup).toBeVisible();
  await expect(popup).toContainText('Details body');
  await expect(popup).not.toContainText('Excluded from preview');
  await expect(popup.locator('mjx-container')).toHaveCount(1);
  await expect(popup.getByRole('button', { name: '展开上下文' })).toBeVisible();
  await expect(popup.locator('.reflo-preview-body')).toHaveAttribute('data-render-path', 'B.md');
  expect(await page.evaluate(() => (window as any).nativeHover)).toBe(0);
  expect(await page.evaluate(() => window.lab.cm.state.doc.toString())).toContain('[[B#Energy|能量章节]]');
  await page.screenshot({ path: '.qa/heading-preview.png' });
});

test('a local heading expands around its actual heading, reads previous and following sections, then restores compact bounds', async ({ page }) => {
  test.setTimeout(45000);
  await seedSectionContext(page);
  const link = page.locator('.cm-hmd-internal-link').filter({ hasText: '章节上下文' });
  // Leave a real return buoy in place before reading the preview.
  await link.click();
  await expect.poll(() => page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(1);
  await page.evaluate(() => {
    window.lab.cm.dispatch({ selection: { anchor: 0 } }); window.lab.cm.scrollDOM.scrollTop = 0;
  });
  const original = await originState(page);
  await link.hover();
  const popup = page.locator('.reflo-preview'), reader = popup.locator('.reflo-preview-context');
  await expectCompactSection(popup);
  await popup.getByRole('button', { name: '展开上下文', exact: true }).click();
  await expectHeadingAnchor(reader, original.source);
  const heading = reader.getByRole('heading', { name: '目标章节', exact: true });
  const anchoredY = (await heading.boundingBox())!.y;
  await reader.hover(); await page.mouse.wheel(0, -180);
  await expect.poll(async () => (await heading.boundingBox())!.y).toBeGreaterThan(anchoredY + 30);
  await readTo(reader, '前一章节起点', 'before');
  await expect(reader.getByRole('heading', { name: '前一章节', exact: true })).toHaveCount(1);
  await readTo(reader, '后一章节终点', 'after');
  await readTo(reader, '紧邻目标章节的真实前文', 'before');
  await expect(reader.getByRole('heading', { name: '目标章节', exact: true })).toHaveCount(1);
  await expect(reader.getByText('目标章节开头正文', { exact: true })).toHaveCount(1);
  expect(await originState(page)).toEqual(original);
  await popup.getByRole('button', { name: '收起上下文', exact: true }).click();
  await expect(reader).toBeHidden(); await expectCompactSection(popup);
  await popup.getByRole('button', { name: '展开上下文', exact: true }).click();
  await expectHeadingAnchor(reader, original.source);
  expect(await originState(page)).toEqual(original);
  await popup.getByRole('button', { name: '关闭预览', exact: true }).click();
  await expect(page.locator('.reflo-preview,.reflo-context-page')).toHaveCount(0);
});

test('Reading view cross-note headings honor default expanded context and preserve their source reading position', async ({ page }) => {
  test.setTimeout(45000);
  await seedSectionContext(page, true);
  await page.evaluate(async () => {
    window.lab.plugin.settings.showContext = true; await window.lab.plugin.saveSettings();
    await window.lab.readingLink('Physics/原子物理学.md#目标章节', 2);
    window.lab.view.getMode = () => 'preview'; window.lab.cm.dom.style.display = 'none';
    const reading = document.querySelector<HTMLElement>('.test-reading')!;
    Object.assign(reading.style, { height: '360px', overflow: 'auto' });
    const before = document.createElement('div'); before.style.height = '100px'; reading.prepend(before);
    reading.appendChild(document.createElement('div')).style.height = '900px'; reading.scrollTop = 50;
  });
  const original = await originState(page);
  await page.locator('.test-reading .internal-link').hover();
  const popup = page.locator('.reflo-preview'), reader = popup.locator('.reflo-preview-context');
  await expect(popup.getByRole('button', { name: '收起上下文', exact: true })).toBeVisible();
  await expectHeadingAnchor(reader, sectionNote);
  await expect(reader.locator('.reflo-context-target .reflo-preview-body')).toHaveAttribute('data-render-path', 'Physics/原子物理学.md');
  expect(await reader.locator('.reflo-context-page').evaluateAll(pages => pages.every(page => page.getAttribute('data-render-path') === 'Physics/原子物理学.md'))).toBe(true);
  await readTo(reader, '前一章节起点', 'before');
  await readTo(reader, '后一章节开头正文', 'after');
  expect(await originState(page)).toEqual(original);
  await popup.getByRole('button', { name: '收起上下文', exact: true }).click();
  await expectCompactSection(popup);
  expect(await originState(page)).toEqual(original);
  await popup.getByRole('button', { name: '关闭预览', exact: true }).click();
  await expect(page.locator('.reflo-preview,.reflo-context-page')).toHaveCount(0);
});

test('a Windows Setext heading at the start of a note keeps its underline out of the first context paragraph', async ({ page }) => {
  await page.evaluate(() => {
    window.lab.addFile('Windows.md', '首章\r\n=\r\n\r\n第一段正文');
    window.lab.replace(0, window.lab.cm.state.doc.length, '参见 [[Windows#首章]]。');
  });
  await page.locator('.cm-hmd-internal-link').filter({ hasText: '首章' }).hover();
  const popup = page.locator('.reflo-preview');
  await popup.getByRole('button', { name: '展开上下文', exact: true }).click();
  const reader = popup.locator('.reflo-preview-context');
  await expect(reader.locator('.reflo-context-target h1')).toHaveText('首章');
  await expect(reader.locator('.reflo-context-page')).toHaveText('第一段正文');
});

test.describe('touch heading context', () => {
  test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
  test('ordinary mobile swipes starting on a heading link scroll without preview, navigation or caret movement', async ({ page }) => {
    await page.goto('/?mobile'); await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    await seedSectionContext(page, true);
    await page.evaluate(() => {
      const { cm, replace } = window.lab;
      replace(cm.state.doc.length, cm.state.doc.length, '\n\n' + '来源笔记后文\n\n'.repeat(50));
    });
    const original = await originState(page);
    const box = (await page.locator('.cm-hmd-internal-link').filter({ hasText: '章节上下文' }).boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const session = await page.context().newCDPSession(page);
    try {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 1; i <= 8; i++) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - 100 * i / 8 }] });
        await page.waitForTimeout(20);
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally { await session.detach(); }
    await expect.poll(() => page.evaluate(() => window.lab.cm.scrollDOM.scrollTop)).toBeGreaterThan(30);
    await expect(page.locator('.reflo-preview')).toHaveCount(0);
    const { scroll: _currentScroll, ...current } = await originState(page);
    const { scroll: _originalScroll, ...unchanged } = original;
    expect(current).toEqual(unchanged);
  });

  test('a mobile cross-note heading keeps the reading position during a round trip between preview sizes', async ({ page }) => {
    await page.goto('/?mobile'); await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    await seedSectionContext(page, true);
    const original = await originState(page);
    await page.locator('.cm-hmd-internal-link').filter({ hasText: '章节上下文' }).tap();
    const popup = page.locator('.reflo-preview'), reader = popup.locator('.reflo-preview-context');
    await expectCompactSection(popup);
    expect(await originState(page)).toEqual(original);
    await popup.getByRole('button', { name: '展开上下文', exact: true }).tap();
    await expectHeadingAnchor(reader, sectionNote);
    const scroll = await reader.evaluate(el => el.scrollTop);
    await popup.getByRole('button', { name: '放大预览', exact: true }).tap();
    await expect(reader).toBeVisible();
    await popup.getByRole('button', { name: '还原大小', exact: true }).tap();
    await expect(popup).toBeVisible();
    await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBe(scroll);
    await expect(reader.getByRole('heading', { name: '目标章节', exact: true })).toHaveCount(1);
    await popup.getByRole('button', { name: '收起上下文', exact: true }).tap();
    await expectCompactSection(popup);
    expect(await originState(page)).toEqual(original);
    await popup.getByRole('button', { name: '关闭预览', exact: true }).tap();
    await expect(page.locator('.reflo-preview,.reflo-mobile-preview-tab,.reflo-context-page')).toHaveCount(0);
  });
});

test('the reported Chinese cross-note link previews from its heading fragment and jumps from the preview into a new tab', async ({ page }) => {
  await page.goto('/?fragmented'); await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(() => {
    window.lab.replace(0, window.lab.cm.state.doc.length, '# 电动力学\n\n参见 [[原子物理学#塞曼效应]]。');
    window.lab.addFile('Physics/Note/原子物理学.md', '# 原子物理学\n## 磁场\n### 塞曼效应\n目标正文\n#### 正常塞曼效应\n子标题正文\n### 下一节\n其他正文');
  });
  const heading = page.locator('.cm-underline').filter({ hasText: '塞曼效应' });
  await heading.hover();
  const popup = page.locator('.reflo-preview');
  await expect(popup).toContainText('目标正文'); await expect(popup).toContainText('子标题正文');
  await expect(popup).not.toContainText('其他正文');
  await expect(popup.locator('.reflo-preview-body')).toHaveAttribute('data-render-path', 'Physics/Note/原子物理学.md');
  expect(await page.evaluate(() => window.lab.leaves.length)).toBe(1);
  await popup.getByRole('button', { name: '跳到原文并留下返回浮标', exact: true }).click();
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('Physics/Note/原子物理学.md');
  expect(await page.evaluate(() => window.lab.view.file.path)).toBe('引用浮标体验.md');
  expect(await page.evaluate(() => window.lab.leaves.at(-1).openState)).toEqual({ active: false, eState: { line: 2 } });
  await page.locator('.reflo-buoy-go:visible').click();
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveViewOfType() === window.lab.view)).toBe(true);
  expect(await page.evaluate(() => window.lab.cm.state.doc.toString())).toContain('[[原子物理学#塞曼效应]]');
});

test('fragmented aliases and headings at every level resolve without requiring a level in the link', async ({ page }) => {
  await page.goto('/?fragmented'); await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(() => {
    window.lab.replace(0, window.lab.cm.state.doc.length, '# 来源\n\n' + Array.from({ length: 6 }, (_, i) => `[[原子物理学#标题${i + 1}|级别${i + 1}]]`).join(' '));
    window.lab.addFile('原子物理学.md', Array.from({ length: 6 }, (_, i) => `${'#'.repeat(i + 1)} 标题${i + 1}\n正文${i + 1}`).join('\n'));
  });
  for (let level = 1; level <= 6; level++) {
    await page.locator('.cm-link-alias').filter({ hasText: `级别${level}` }).hover();
    await expect(page.locator('.reflo-preview-identity strong')).toHaveText(`标题${level}`);
    await expect(page.locator('.reflo-preview-body')).toContainText(`正文${level}`);
  }
  await page.locator('.cm-link-alias').filter({ hasText: '级别6' }).click();
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('原子物理学.md');
  expect(await page.evaluate(() => window.lab.leaves.length)).toBe(2);
});

test('Reading view canonical and encoded hrefs match a short source link and retain source offsets', async ({ page }) => {
  await page.evaluate(async () => {
    window.lab.replace(0, window.lab.cm.state.doc.length, '# 来源\n\n[[原子物理学#塞曼效应|查看]]\n\n[[原子物理学#塞曼效应|再看]]');
    window.lab.addFile('Physics/Note/原子物理学.md', '# 原子物理学\n### 塞曼效应\n跨笔记正文');
    await window.lab.readingLink('Physics/Note/原子物理学.md#塞曼效应', 2);
    await window.lab.readingLink(encodeURI('Physics/Note/原子物理学.md#塞曼效应'), 4);
    window.lab.view.getMode = () => 'preview';
  });
  for (const anchor of await page.locator('.test-reading .internal-link').all()) {
    await anchor.hover();
    await expect(page.locator('.reflo-preview')).toContainText('跨笔记正文');
  }
  await page.locator('.test-reading .internal-link').last().click();
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('Physics/Note/原子物理学.md');
  expect(await page.evaluate(() => window.lab.plugin.returnPoints()[0].from)).toBe(await page.evaluate(() => window.lab.cm.state.doc.toString().lastIndexOf('[[')));
});

test('an explicit link to the same note stays in its tab and preserves unrelated tabs', async ({ page }) => {
  await page.evaluate(() => {
    window.lab.replace(0, 0, '[[引用浮标体验#Local|同篇]]\n\n');
    window.lab.addPane('B.md');
  });
  await page.locator('.cm-hmd-internal-link').filter({ hasText: '同篇' }).click();
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveViewOfType() === window.lab.view)).toBe(true);
  expect(await page.evaluate(() => window.lab.leaves.map((leaf: any) => leaf.view.file.path))).toEqual(['引用浮标体验.md', 'B.md']);
});

test('A to B to C opens new tabs and returns to the original tabs without replacing them', async ({ page }) => {
  const original = await page.evaluate(() => ({ source: window.lab.cm.state.doc.toString(), cursor: window.lab.cm.state.selection.main.head, scroll: window.lab.cm.scrollDOM.scrollTop }));
  await page.locator('.cm-hmd-internal-link').filter({ hasText: '能量章节' }).click();
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('B.md');
  expect(await page.evaluate(() => window.lab.view.file.path)).toBe('引用浮标体验.md');
  expect(await page.evaluate(() => ({ source: window.lab.cm.state.doc.toString(), cursor: window.lab.cm.state.selection.main.head, scroll: window.lab.cm.scrollDOM.scrollTop }))).toEqual(original);
  await expect(page.locator('.reflo-buoy:visible')).toHaveCount(1);
  await expect(page.locator('.reflo-buoy-go:visible')).toContainText('引用浮标体验');
  await page.locator('.cm-hmd-internal-link:visible').filter({ hasText: '继续到 C' }).click();
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('C.md');
  expect(await page.evaluate(() => window.lab.leaves.map((leaf: any) => leaf.view.file.path))).toEqual(['引用浮标体验.md', 'B.md', 'C.md']);
  await expect(page.locator('.reflo-buoy:visible')).toHaveCount(2);
  await page.screenshot({ path: '.qa/heading-return-stack.png' });
  await page.locator('.reflo-buoy-go:visible').first().click();
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('B.md');
  await expect(page.locator('.reflo-buoy:visible')).toHaveCount(1);
  await page.evaluate(() => window.lab.plugin.commands.find((c: any) => c.id === 'return-to-buoy').checkCallback(false));
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('引用浮标体验.md');
  await expect(page.locator('.reflo-buoys:visible')).toHaveCount(0);
  expect(await page.evaluate(() => window.lab.cm.state.doc.toString())).toContain('[[B#Energy|能量章节]]');
});

test('cross-note return restores a distant viewport and follows edits while away', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { plugin, cm, view, EditorView } = window.lab;
    const offset = cm.state.doc.length;
    window.lab.replace(offset, offset, '\n\n[[B#Energy]]\n');
    cm.dispatch({ selection: { anchor: offset }, effects: EditorView.scrollIntoView(offset, { y: 'center' }) });
    await new Promise(r => setTimeout(r, 150));
    const beforeY = cm.coordsAtPos(offset)!.top;
    const ref = (await window.lab.index()).headingLinks.at(-1);
    await plugin.followHeading(cm.dom, ref, { path: view.file.path, from: ref.from, to: ref.to, cm });
    const point = plugin.returnPoints()[0], old = point.from;
    // The original editor is still open in its own tab and can receive edits.
    window.lab.replace(0, 0, '插入内容\n\n');
    await new Promise(r => setTimeout(r, 100));
    const mapped = point.from - old;
    await plugin.returnTo(point, view);
    await new Promise(r => setTimeout(r, 250));
    return { mapped, beforeY, afterY: cm.coordsAtPos(offset + 6)!.top, count: plugin.returnPoints().length };
  });
  expect(result.mapped).toBe(6);
  expect(Math.abs(result.beforeY - result.afterY)).toBeLessThan(4);
  expect(result.count).toBe(0);
});

test('local sections work without changing source and missing targets leave no markers', async ({ page }) => {
  await page.locator('.cm-hmd-internal-link').filter({ hasText: '本节' }).click();
  await expect(page.locator('.reflo-buoy')).toHaveCount(1);
  await page.locator('.reflo-buoy-go').click();
  await page.evaluate(() => window.lab.replace(0, 0, '[[Missing#No]]\n[[B#Missing]]\n'));
  for (const text of ['Missing#No', 'B#Missing']) {
    await page.locator('.cm-hmd-internal-link').filter({ hasText: text }).click();
    await expect(page.locator('.reflo-preview')).toContainText('未找到这个章节');
    await expect(page.locator('.reflo-preview button[aria-label="跳到原文并留下返回浮标"]')).toBeDisabled();
    expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
    await page.keyboard.press('Escape');
  }
});

test('modified clicks, editing a link and the disabled switch preserve native events', async ({ page }) => {
  const result = await page.evaluate(() => {
    const { plugin, cm } = window.lab;
    const link = document.querySelector('.cm-hmd-internal-link')!;
    const native = (options: any = {}) => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...options }));
    const modified = ['ctrlKey', 'metaKey', 'shiftKey', 'altKey'].map(key => native({ [key]: true }));
    plugin.settings.headingLinks = false;
    const disabled = native(); plugin.settings.headingLinks = true;
    cm.dispatch({ selection: { anchor: cm.state.doc.toString().indexOf('[[B#') + 4 } });
    const editing = native();
    return { modified, disabled, editing, count: plugin.returnPoints().length };
  });
  expect(result).toEqual({ modified: [true, true, true, true], disabled: true, editing: true, count: 0 });
});

test('Reading view aliases resolve from section offsets and support keyboard navigation', async ({ page }) => {
  await page.evaluate(async () => {
    await window.lab.readingLink('B#Energy', 2);
    const scroller = document.querySelector<HTMLElement>('.test-reading')!;
    Object.assign(scroller.style, { height: '100px', overflow: 'auto' });
    scroller.createDiv().style.height = '900px'; scroller.scrollTop = 50;
    window.lab.view.getMode = () => 'preview';
  });
  await page.locator('.test-reading .internal-link').focus();
  await expect(page.locator('.reflo-preview')).toContainText('Energy body');
  await page.locator('.test-reading .internal-link').press('Enter');
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('B.md');
  expect(await page.evaluate(() => window.lab.view.file.path)).toBe('引用浮标体验.md');
  expect(await page.evaluate(() => window.lab.plugin.returnPoints()[0].from)).toBe(13);
  // Focusing the link may scroll it into view; the point uses the Reading scroller, not hidden CM.
  expect(await page.evaluate(() => window.lab.plugin.returnPoints()[0].viewportFrom)).toBe(13);
});

test('returns choose the original split pane; closed panes fall back to the current pane', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { plugin, cm, view, leaf, app, addPane, leaves } = window.lab;
    const duplicate = addPane(view.file.path);
    const ref = (await window.lab.index()).headingLinks[0];
    await plugin.followHeading(cm.dom, ref, { path: view.file.path, from: ref.from, to: ref.to, cm });
    app.workspace.setActiveLeaf(duplicate.leaf);
    await plugin.returnTo(plugin.returnPoints()[0], duplicate.view);
    const correctPane = app.workspace.getActiveViewOfType() === view;
    await plugin.followHeading(cm.dom, ref, { path: view.file.path, from: ref.from, to: ref.to, cm });
    const other = addPane('C.md');
    leaves.splice(leaves.indexOf(leaf), 1); leaves.splice(leaves.indexOf(duplicate.leaf), 1);
    cm.dom.remove(); duplicate.cm.dom.remove();
    app.workspace.setActiveLeaf(other.leaf); plugin.refreshPanels();
    await plugin.returnTo(plugin.returnPoints()[0], other.view);
    return { correctPane, fallback: other.view.file.path, count: plugin.returnPoints().length };
  });
  expect(result).toEqual({ correctPane: true, fallback: '引用浮标体验.md', count: 0 });
});

test('renaming a destination refreshes pinned previews; deletion disables jumping', async ({ page }) => {
  await page.locator('.cm-hmd-internal-link').filter({ hasText: '能量章节' }).hover();
  await page.locator('.reflo-preview').getByRole('button', { name: '固定此预览，留在旁边对照', exact: true }).click();
  await page.evaluate(() => {
    const { files, emit, plugin } = window.lab;
    const entry = files.get('B.md'); files.delete('B.md'); entry.file.path = 'Renamed.md'; files.set('Renamed.md', entry);
    emit('rename', entry.file, 'B.md'); plugin.previews.refresh();
  });
  await expect(page.locator('.reflo-preview-location')).toHaveText('Renamed');
  await page.evaluate(() => {
    const { files, emit } = window.lab;
    const entry = files.get('Renamed.md'); files.delete('Renamed.md'); emit('delete', entry.file);
  });
  await expect(page.locator('.reflo-preview')).toContainText('未找到这个章节');
  await expect(page.locator('.reflo-preview button[aria-label="跳到原文并留下返回浮标"]')).toBeDisabled();
});

test('failed cross-file opens preserve return markers and never create a failed-jump marker', async ({ page }) => {
  await page.evaluate(() => {
    const workspace = window.lab.app.workspace, getLeaf = workspace.getLeaf;
    workspace.getLeaf = (mode: any) => {
      const leaf = getLeaf(mode); leaf.openFile = async () => { throw new Error('test open failure'); }; return leaf;
    };
  });
  await page.locator('.cm-hmd-internal-link').filter({ hasText: '能量章节' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).notices)).toContain('无法打开目标笔记，请重试。');
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
  expect(await page.evaluate(() => window.lab.leaves.length)).toBe(1);
  expect(await page.evaluate(() => window.lab.view.file.path)).toBe('引用浮标体验.md');
});

test('mobile native heading links can reopen after closing and leave only the cross-note return marker', async ({ page }) => {
  await page.goto('/?mobile'); await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.setViewportSize({ width: 412, height: 915 }); await seed(page);
  await page.locator('.cm-hmd-internal-link').filter({ hasText: '能量章节' }).click();
  const popup = page.locator('.reflo-preview');
  await expect(popup).toContainText('Energy body');
  await popup.getByRole('button', { name: '关闭预览', exact: true }).click();
  await expect(page.locator('.reflo-preview,.reflo-mobile-preview-tab')).toHaveCount(0);
  await page.locator('.cm-hmd-internal-link').filter({ hasText: '能量章节' }).click();
  await expect(popup).toContainText('Energy body');
  await popup.getByRole('button', { name: '跳到原文并留下返回浮标', exact: true }).click();
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('B.md');
  expect(await page.evaluate(() => window.lab.view.file.path)).toBe('引用浮标体验.md');
  await expect(page.locator('.reflo-mobile-buoy:visible')).toHaveText('↩ 1');
  await expect(page.locator('.reflo-preview,.reflo-mobile-preview-tab')).toHaveCount(0);
  await page.screenshot({ path: '.qa/heading-mobile.png' });
  await page.locator('.reflo-mobile-buoy:visible').click();
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('引用浮标体验.md');
  await expect(page.locator('.reflo-mobile-buoy')).toHaveCount(0);
});
