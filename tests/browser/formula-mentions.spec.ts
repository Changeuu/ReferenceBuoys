import { expect, test, type Page } from '@playwright/test';

const definitionPath = 'Physics/定义.md';
const sourcePath = 'Physics/来源.md';
const definition = '# 定义\n\n第一处 @{1.1.b}。\n\n$$E=mc^2\\tag{1.1.b}$$\n\n第二处 @{定义}{1.1.b}。\n\n假的 `@{1.1.b}`。';
const source = '# 来源\n\n来源引用 @{定义}{1.1.b}。\n\n本篇同名 @{1.1.b}。\n\n$$q=0\\tag{1.1.b}$$';

async function prepare(page: Page, duplicate = false, note = definition) {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(async ({ definition, source, duplicate }) => {
    const { addFile, openFile, plugin, app, cm } = window.lab;
    addFile('Physics/定义.md', definition + (duplicate ? '\n\n$$F=ma\\tag{1.1.b}$$' : ''));
    addFile('Physics/来源.md', source);
    addFile('Physics/其他.md', '# 其他\n\n正确 @{定义}{1.1.b}。\n\n本篇 @{1.1.b}，另外 @{同名}{1.1.b}。');
    addFile('Physics/同名.md', '# 同名\n\n$$z=1\\tag{1.1.b}$$\n\n@{1.1.b}');
    addFile('Physics/sub/嵌套.md', '@{定义}{1.1.b}');
    addFile('Other/其他.md', '@{定义}{1.1.b}');
    await openFile('Physics/来源.md');
    cm.dispatch({ selection: { anchor: 0 } }); cm.scrollDOM.scrollTop = 0;
    plugin.settings.hoverDelay = 40;
    const queryLog = { reads: [] as string[], enumerations: [] as string[] };
    const read = app.vault.cachedRead.bind(app.vault);
    app.vault.cachedRead = async (file: any) => { queryLog.reads.push(file.path); return read(file); };
    app.vault.getMarkdownFiles = () => { throw new Error('A mention query must not enumerate the whole vault'); };
    const siblings = plugin.siblingMarkdownPaths.bind(plugin);
    plugin.siblingMarkdownPaths = (path: string) => { queryLog.enumerations.push(path); return siblings(path); };
    window.lab.mentionQueryLog = queryLog;
  }, { definition: note, source, duplicate });
  await page.locator('#editor .reflo-reference').first().hover();
  const card = page.locator('.reflo-preview');
  await expect(card).toBeVisible();
  if (duplicate) await card.locator('.reflo-candidate').first().click();
  await expect(card.locator('mjx-container')).toHaveCount(1);
  return card;
}

async function openList(page: Page) {
  const card = page.locator('.reflo-preview');
  await card.getByRole('button', { name: '引用处', exact: true }).click();
  const panel = card.locator('.reflo-formula-mentions');
  await expect(panel).toHaveAttribute('aria-busy', 'false');
  return panel;
}

async function noteState(page: Page) {
  return page.evaluate(() => ({
    source: window.lab.cm.state.doc.toString(), selection: window.lab.cm.state.selection.toJSON(),
    path: window.lab.app.workspace.getActiveFile().path, leaves: window.lab.leaves.length,
    buoys: window.lab.plugin.returnPoints().length,
  }));
}

test('formula mentions query only the definition and known source until the reader explicitly chooses the folder', async ({ page }) => {
  const card = await prepare(page), original = await noteState(page);
  expect(await page.evaluate(() => window.lab.mentionQueryLog.enumerations)).toEqual([]);
  expect(await page.evaluate(() => window.lab.mentionQueryLog.reads.every((path: string) => ['Physics/定义.md', 'Physics/来源.md'].includes(path)))).toBe(true);
  const panel = await openList(page), rows = panel.locator('.reflo-formula-mention');
  await expect(rows).toHaveCount(3);
  await expect(panel.locator('.reflo-formula-mention-location')).toHaveText(['定义 · 第 3 行', '定义 · 第 7 行', '来源 · 第 3 行']);
  await expect(panel.locator('.reflo-formula-mention-excerpt')).toHaveText(['第一处 （式 1.1.b）。', '第二处 （式 1.1.b）。', '来源引用 （式 1.1.b）。']);
  await expect(panel.locator('.reflo-mention-heading')).toHaveText(['# 定义', '# 定义', '# 来源']);
  await expect(panel.getByRole('button', { name: '本篇及来源', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(card.locator(':scope > .reflo-preview-body')).toBeHidden();
  expect(await page.evaluate(() => window.lab.mentionQueryLog.enumerations)).toEqual([]);
  await panel.getByRole('button', { name: '同文件夹', exact: true }).click();
  await expect(rows).toHaveCount(4);
  expect(await rows.evaluateAll(elements => elements.map(el => (el as HTMLElement).dataset.path))).toEqual([
    definitionPath, definitionPath, sourcePath, 'Physics/其他.md',
  ]);
  expect(await page.evaluate(() => window.lab.mentionQueryLog.enumerations)).toEqual([definitionPath]);
  expect(await page.evaluate(() => window.lab.mentionQueryLog.reads.some((path: string) => /\/sub\/|^Other\//.test(path)))).toBe(false);
  // Opening a list does not retain every folder document in the shared index cache.
  expect(await page.evaluate(() => ['Physics/其他.md', 'Physics/同名.md'].some(path => window.lab.plugin.cache.has(path)))).toBe(false);
  await card.getByRole('button', { name: '返回预览', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(card.locator(':scope > .reflo-preview-body')).toBeVisible();
  expect(await noteState(page)).toEqual(original);
});

test('a mention opens its exact occurrence in a new tab and the return buoy restores the source note', async ({ page }) => {
  await prepare(page); const original = await noteState(page);
  const panel = await openList(page), first = panel.locator('.reflo-formula-mention').first();
  const end = Number(await first.getAttribute('data-to'));
  await panel.locator('.reflo-mention-jump').first().click();
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe(definitionPath);
  expect(await page.evaluate(() => window.lab.leaves.length)).toBe(original.leaves + 1);
  expect(await page.evaluate(() => window.lab.plugin.cmForView(window.lab.app.workspace.getActiveViewOfType()).state.selection.main.head)).toBe(end);
  expect(await page.evaluate(() => window.lab.cm.state.doc.toString())).toBe(original.source);
  await expect(page.locator('.reflo-buoy-go:visible')).toHaveCount(1);
  await page.locator('.reflo-buoy-go:visible').click();
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe(sourcePath);
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
  expect(await page.evaluate(() => window.lab.cm.state.selection.toJSON())).toEqual(original.selection);
  expect(await page.evaluate(() => window.lab.cm.state.doc.toString())).toBe(original.source);
});

test('editing before the formula updates its target offset but never automatically refreshes mention results', async ({ page }) => {
  const card = await prepare(page);
  await card.getByRole('button', { name: '固定此预览，留在旁边对照', exact: true }).click();
  const panel = await openList(page);
  const before = await page.evaluate(() => {
    const preview: any = [...window.lab.plugin.previews.cards][0];
    return { generation: preview.mentions.generation, from: preview.mentions.target.from };
  });
  const oldRow = Number(await panel.locator('.reflo-formula-mention').first().getAttribute('data-from'));
  await page.evaluate(() => {
    const { files, modifyFile } = window.lab;
    modifyFile('Physics/定义.md', '\n\n' + files.get('Physics/定义.md').source);
  });
  await expect.poll(() => page.evaluate(() => ([...window.lab.plugin.previews.cards][0] as any).mentions?.target.from)).toBe(before.from + 2);
  expect(await page.evaluate(() => ([...window.lab.plugin.previews.cards][0] as any).mentions.generation)).toBe(before.generation);
  await expect(panel.locator('.reflo-formula-mention').first()).toHaveAttribute('data-from', String(oldRow));
  await panel.getByRole('button', { name: '重新查找引用处', exact: true }).click();
  await expect(panel.locator('.reflo-formula-mention').first()).toHaveAttribute('data-from', String(oldRow + 2));
  await expect(panel.locator('.reflo-formula-mention-location').first()).toHaveText('定义 · 第 5 行');
  await expect(panel.locator('.reflo-formula-mention')).toHaveCount(3);
});

test('a stale occurrence refuses to jump; refreshing replaces it and releases the old row handlers', async ({ page }) => {
  const card = await prepare(page);
  await card.getByRole('button', { name: '固定此预览，留在旁边对照', exact: true }).click();
  const panel = await openList(page), sourceRow = panel.locator(`.reflo-formula-mention[data-path="${sourcePath}"]`);
  const oldFrom = Number(await sourceRow.getAttribute('data-from'));
  await page.evaluate(() => {
    const preview: any = [...window.lab.plugin.previews.cards][0];
    window.lab.oldMentionRow = preview.mentions.list.querySelector('[data-path="Physics/来源.md"]');
    window.lab.oldMentionRowsSignal = preview.mentions.rows.signal;
    window.lab.replace(0, 0, '\n');
  });
  await sourceRow.click();
  await expect(panel.getByRole('status')).toHaveText('引用位置已变化，请刷新后再试。');
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
  expect(await page.evaluate(() => window.lab.leaves.length)).toBe(1);
  await panel.getByRole('button', { name: '重新查找引用处', exact: true }).click();
  await expect(sourceRow).toHaveAttribute('data-from', String(oldFrom + 1));
  expect(await page.evaluate(() => window.lab.oldMentionRowsSignal.aborted)).toBe(true);
  await page.evaluate(() => window.lab.oldMentionRow.click());
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
  await expect(panel.getByRole('status')).toHaveText('');
});

test('duplicate formula tags retain their mention list and explain its number-only ambiguity', async ({ page }) => {
  await prepare(page, true);
  const panel = await openList(page);
  await expect(panel.getByRole('status')).toHaveText('本篇有多个同号公式，以下引用只指定编号。');
  await expect(panel.locator('.reflo-formula-mention')).toHaveCount(3);
});

async function deferNextQuery(page: Page) {
  await page.evaluate(() => {
    const preview: any = [...window.lab.plugin.previews.cards][0], host = preview.mentions.host;
    const read = host.getIndex.bind(host);
    let next = true;
    host.getIndex = async (path: string) => {
      if (next) {
        next = false;
        await new Promise<void>(resolve => { window.lab.releaseMentionQuery = resolve; });
      }
      return read(path);
    };
  });
}

test('a late folder query cannot replace a newer default query or begin reading siblings after cancellation', async ({ page }) => {
  await prepare(page); const panel = await openList(page);
  await deferNextQuery(page);
  await panel.getByRole('button', { name: '同文件夹', exact: true }).click();
  await expect(panel).toHaveAttribute('aria-busy', 'true');
  await panel.getByRole('button', { name: '本篇及来源', exact: true }).click();
  await expect(panel.locator('.reflo-formula-mention')).toHaveCount(3);
  await page.evaluate(() => window.lab.releaseMentionQuery());
  await expect(panel).toHaveAttribute('aria-busy', 'false');
  await expect(panel.locator('.reflo-formula-mention')).toHaveCount(3);
  await expect(panel.getByRole('button', { name: '本篇及来源', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.lab.mentionQueryLog.enumerations)).toEqual([]);
});

for (const close of ['restore', 'unload'] as const) test(`a pending query never resurrects the list after ${close}`, async ({ page }) => {
  const card = await prepare(page), panel = await openList(page);
  await deferNextQuery(page);
  await panel.getByRole('button', { name: '重新查找引用处', exact: true }).click();
  await expect(panel).toHaveAttribute('aria-busy', 'true');
  if (close === 'restore') await card.getByRole('button', { name: '返回预览', exact: true }).click();
  else await page.evaluate(() => { window.lab.plugin.onunload(); window.lab.plugin.unload(); });
  await page.evaluate(() => window.lab.releaseMentionQuery());
  await expect(page.locator('.reflo-formula-mentions')).toHaveCount(0);
  if (close === 'restore') await expect(card.locator(':scope > .reflo-preview-body')).toBeVisible();
  else await expect(card).toHaveCount(0);
});

test('citation cards render math and nearest headings, distinguishing two references in the same line', async ({ page }, info) => {
  const example = [
    '# 量子力学', '$$E=mc^2\\tag{1.1.b}$$', '## 波函数的性质',
    '回过头来看**薛定谔方程**@{1.1.b}：$i\\hbar\\frac{\\partial\\Psi}{\\partial t}=-\\frac{\\hbar^2}{2m}\\frac{\\partial^2\\Psi}{\\partial x^2}+V\\Psi$，'
      + '会发现如果 $\\Psi(x,t)$ 是@{1.1.b}的一个解，那么 $A\\Psi(x,t)$ 也是。',
    '### 归一化条件', '由 @{1.1.b}，可得 $$\\int |\\Psi|^2 dx=1$$。参见 [[#波函数的性质|上文]]。',
  ].join('\n\n');
  const card = await prepare(page, false, example);
  const panel = await openList(page), rows = panel.locator('.reflo-formula-mention');
  await expect(rows).toHaveCount(4);
  await expect(rows.locator('.reflo-mention-heading')).toHaveText(['# 波函数的性质', '# 波函数的性质', '# 归一化条件', '# 来源']);
  await expect(rows.first().locator('strong')).toHaveText('薛定谔方程');
  await expect(rows.first().locator('mjx-container').first()).toBeVisible();
  await expect(rows.nth(1).locator('mjx-container').first()).toBeVisible();
  await expect(rows.locator('.reflo-mention-hit')).toHaveCount(4);
  await expect(rows.first().locator('.reflo-mention-hit ~ .reflo-mention-ref')).toHaveCount(1);
  await expect(rows.first()).not.toHaveAttribute('aria-label', /@\{/);
  await expect(rows.first()).not.toContainText(/@{|\\frac|\$/);
  expect(await rows.first().evaluate(el => {
    const location = el.querySelector('.reflo-formula-mention-location')!.getBoundingClientRect();
    const title = el.querySelector('.reflo-mention-heading')!.getBoundingClientRect();
    return title.left > location.right && Math.abs(title.top - location.top) < 3;
  })).toBe(true);
  if (process.env.RB_SCREENSHOTS) await card.screenshot({ path: info.outputPath('citations.png') });
  await rows.nth(2).scrollIntoViewIfNeeded();
  await expect(rows.nth(2).locator('mjx-container[display="true"]')).toBeVisible();
  await expect(rows.nth(2)).toContainText('上文');
  await expect(rows.nth(2).locator('a')).toHaveCount(0);
  await rows.nth(2).click();
  await expect(card.locator('.reflo-preview-identity strong')).toHaveText('引用原句');
  await card.locator('.reflo-history-back').click();
  await expect(rows.nth(2).locator('.reflo-mention-heading')).toHaveText('# 归一化条件');
});

test('offscreen citations defer MathJax and scrolling renders later cards', async ({page}) => {
  const many = '$$E=mc^2\\tag{1.1.b}$$\n\n' + Array.from({length: 80}, (_, i) =>
    '第 ' + i + ' 处 @{1.1.b} 见 $x_' + i + '$。').join('\n\n');
  await prepare(page, false, many);
  const panel = await openList(page), rows = panel.locator('.reflo-formula-mention');
  await expect(rows).toHaveCount(81);
  await expect(rows.first().locator('.reflo-mention-heading')).toHaveText('# 正文');
  await expect(rows.first().locator('mjx-container')).toHaveCount(1);
  expect(await panel.locator('mjx-container').count()).toBeLessThan(30);
  const distant = rows.nth(76);
  await expect(distant.locator('mjx-container')).toHaveCount(0);
  await distant.scrollIntoViewIfNeeded();
  await expect(distant.locator('mjx-container')).toHaveCount(1);
  await expect(distant.locator('.reflo-mention-hit')).toHaveText('（式 1.1.b）');
});
