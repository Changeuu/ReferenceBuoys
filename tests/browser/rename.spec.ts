import { test, expect, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
});

const notice = '.reflo-rename-notice';
const review = '.reflo-rename-notice .mod-cta';
const apply = '.reflo-rename-actions .mod-cta';

async function start(page: Page, source: string, original: string, next: string) {
  await page.evaluate(({ source, original, next }) => {
    const { cm, replace } = window.lab;
    replace(0, cm.state.doc.length, source);
    const at = source.indexOf(original);
    cm.focus();
    cm.dispatch({ selection: { anchor: at, head: at + original.length } });
    cm.dispatch({ changes: { from: at, to: at + original.length, insert: next }, selection: { anchor: at + next.length }, userEvent: 'input.type' });
  }, { source, original, next });
}

async function leave(page: Page) {
  await page.evaluate(() => {
    const cm = window.lab.cm;
    cm.dispatch({ selection: { anchor: cm.state.doc.length } });
  });
}
const text = (page: Page) => page.evaluate(() => window.lab.cm.state.doc.toString());

test('an open pane, a file backlink or another section never prompt for an unused heading', async ({ page }) => {
  await page.evaluate(() => {
    const lab = window.lab, { app, addFile, addPane, file } = lab;
    addFile('其他.md', '## 旧标题\n[[#旧标题]] [[引用浮标体验#其余|旧标题]]');
    addPane('其他.md');
    addFile('目录.md', '[[引用浮标体验]] [[引用浮标体验#其余]]');
    app.metadataCache.resolvedLinks = { '目录.md': { [file.path]: 2 } };
    app.metadataCache.getFileCache = () => ({ links: [{ link: '引用浮标体验' }, { link: '引用浮标体验#其余' }] });
    const read = app.vault.cachedRead;
    lab.renameReads = [];
    app.vault.cachedRead = (f: any) => { lab.renameReads.push(f.path); return read(f); };
  });
  for (const next of ['新标题', '其余']) {
    await start(page, '## 旧标题\n正文\n## 其余\n[[#其余]]', '旧标题', next);
    await leave(page);
    await page.waitForTimeout(600);
    await expect(page.locator(notice)).toHaveCount(0);
  }
  expect(await page.evaluate(() => window.lab.renameReads)).not.toContain('目录.md');
});

test('a verified cross-note heading link alone opens review and preserves its alias', async ({ page }) => {
  await page.evaluate(() => {
    const { app, addFile, file, files } = window.lab;
    addFile('目录.md', '[[引用浮标体验#旧标题|去看原文]]');
    app.metadataCache.resolvedLinks = { '目录.md': { [file.path]: 1 } };
    app.metadataCache.getFileCache = () => ({ links: [{ link: '引用浮标体验#旧标题' }] });
    app.vault.process = async (f: any, fn: (source: string) => string) => {
      const entry = files.get(f.path);
      entry.source = fn(entry.source);
    };
  });
  await start(page, '## 旧标题\n正文', '旧标题', '新标题');
  await leave(page);
  await expect(page.locator(notice)).toContainText('跨篇引用');
  await page.locator(review).click();
  await expect(page.locator('.reflo-rename-list del')).toHaveText('[[引用浮标体验#旧标题|去看原文]]');
  await page.locator(apply).click();
  await expect(page.locator('.reflo-rename-list')).toHaveCount(0);
  expect(await page.evaluate(() => window.lab.files.get('目录.md').source)).toBe('[[引用浮标体验#新标题|去看原文]]');
});

test('a late backlink read cannot prompt for a superseded heading edit', async ({ page }) => {
  await page.evaluate(() => {
    const lab = window.lab, { app, addFile, file } = lab;
    addFile('索引.md', '[[引用浮标体验#旧标题]]');
    app.metadataCache.resolvedLinks = { '索引.md': { [file.path]: 1 } };
    const read = app.vault.cachedRead;
    app.vault.cachedRead = async (f: any) => {
      if (f.path === '索引.md') await new Promise(resolve => { lab.releaseRead = resolve; });
      return read(f);
    };
  });
  await start(page, '## 旧标题\n正文', '旧标题', '临时标题');
  await leave(page);
  await page.waitForFunction(() => !!window.lab.releaseRead);
  await expect(page.locator(notice)).toHaveCount(0);
  await page.evaluate(() => {
    const { cm, releaseRead } = window.lab;
    cm.dispatch({ changes: { from: 3, to: 7, insert: '最后的标题' }, selection: { anchor: 8 }, userEvent: 'input.type' });
    releaseRead();
  });
  await page.waitForTimeout(450);
  await expect(page.locator(notice)).toHaveCount(0);
});

test('does not interrupt typing, preserves wikilink aliases, reviews selected edits and supports undo', async ({ page }) => {
  const source = '## 原标题\n正文 [[#原标题|显示文字]] 再去 [[#原标题]]。';
  await start(page, source, '原标题', '新');
  await page.waitForTimeout(550);
  await expect(page.locator(notice)).toHaveCount(0);
  await page.evaluate(() => {
    const { cm } = window.lab;
    const from = cm.state.selection.main.head;
    cm.dispatch({ changes: { from, insert: '章节' }, selection: { anchor: from + 2 }, userEvent: 'input.type' });
  });
  await leave(page);
  await expect(page.locator(notice)).toContainText('新章节');
  await page.locator(review).click();
  await expect(page.locator('.reflo-rename-list input')).toHaveCount(2);
  await page.locator('.reflo-rename-list input').last().uncheck();
  await page.locator(apply).click();
  expect(await text(page)).toBe('## 新章节\n正文 [[#新章节|显示文字]] 再去 [[#原标题]]。');
  await page.evaluate(() => window.lab.undo());
  expect(await text(page)).toBe(source.replace('原标题', '新章节'));
});

test('a conflict offers a comparison only, and cancelling a review changes no links', async ({ page }) => {
  const source = '$$a\\tag{1.1}$$\n$$b\\tag{1.2}$$\n看 @{1.1}。';
  await start(page, source, '1.1', '1.2'); await leave(page);
  await page.locator(review).click();
  await expect(page.locator('.reflo-rename-compare')).toHaveCount(2);
  await expect(page.locator(apply)).toHaveCount(0);
  expect(await text(page)).toBe(source.replace('1.1', '1.2'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await start(page, source, '1.1', '1.1a'); await leave(page);
  await page.locator(review).click();
  await page.locator('.reflo-rename-actions button').first().click();
  expect(await text(page)).toBe(source.replace('1.1', '1.1a'));
});

test('same-folder changes require exact old versions and omit foreign bare labels', async ({ page }) => {
  await page.evaluate(() => {
    const { addFile, app, files } = window.lab;
    for (const p of ['A.md', 'B.md', 'sub/C.md']) addFile(p, '@{引用浮标体验}{2.3} @{2.3}');
    app.vault.process = async (file: any, fn: (s: string) => string) => {
      const entry = files.get(file.path);
      entry.source = fn(entry.source);
    };
  });
  await start(page, '$$x\\tag{2.3}$$\n正文 @{2.3}', '2.3', '2.3a');
  await leave(page); await page.locator(review).click();
  await expect(page.locator('.reflo-rename-list input')).toHaveCount(3);
  await page.evaluate(() => { window.lab.files.get('A.md').source = '更新过的原文'; });
  await page.locator(apply).click();
  await expect(page.locator('.reflo-rename-list')).toHaveCount(0);
  expect(await text(page)).toContain('正文 @{2.3a}');
  expect(await page.evaluate(() => ['A.md', 'B.md', 'sub/C.md'].map(p => window.lab.files.get(p).source)))
    .toEqual(['更新过的原文', '@{引用浮标体验}{2.3a} @{2.3}', '@{引用浮标体验}{2.3} @{2.3}']);
});

test('resolving a duplicate only offers the original label, never the intermediate conflict', async ({ page }) => {
  const source = '$$a\\tag{2.12}$$\n$$b\\tag{2.13}$$\n参见 @{2.12} 和 @{2.13}。';
  await start(page, source, '2.12', '2.13'); await leave(page);
  await expect(page.locator(notice)).toBeVisible();
  await page.evaluate(() => {
    const { cm } = window.lab;
    const from = cm.state.doc.toString().indexOf('2.13');
    cm.focus();
    cm.dispatch({ changes: { from, to: from + 4, insert: '2.12a' }, selection: { anchor: from + 5 }, userEvent: 'input.type' });
  });
  await leave(page);
  await page.locator(review).click();
  await expect(page.locator('.reflo-rename-list del')).toHaveText('@{2.12}');
  await page.locator(apply).click();
  expect(await text(page)).toBe(source.replaceAll('2.12', '2.12a'));
});

test('edits to the destination while reviewing invalidate the entire proposed update', async ({ page }) => {
  await start(page, '## 一章\n[[#一章]]', '一章', '二章');
  await leave(page); await page.locator(review).click();
  await expect(page.locator(apply)).toBeEnabled();
  await page.evaluate(() => window.lab.replace(0, 0, '新增正文\n'));
  await page.locator(apply).click();
  expect(await text(page)).toBe('新增正文\n## 二章\n[[#一章]]');
});
