import { test, expect, type Page } from '@playwright/test';

const sourcePath = 'Physics/第三章.md';
const equationPath = 'Physics/第二章.md';

async function seed(page: Page) {
  await page.evaluate(async () => {
    window.lab.addFile('Physics/第三章.md', '# 第三章\n\n由 @{第二章}{2.1.Gauss} 和 @fig{第二章}{2.1} 得到结果。\n\n@{duplicate} @{outside}');
    window.lab.addFile('Physics/第二章.md', '# 第二章\n\n公式前文\n\n$$ E=mc^2 \\tag{2.1.Gauss} $$\n\n公式后文\n\n![示意图](diagram.png)\n@#fig{2.1} 第二章图片说明');
    // Same heading and source offsets in two notes exercise path-aware choices.
    window.lab.addFile('Physics/第一章.md', '# 目标\n\n$$a=1\\tag{duplicate}$$');
    window.lab.addFile('Physics/附录.md', '# 目标\n\n$$b=2\\tag{duplicate}$$');
    window.lab.addFile('Physics/sub/补充.md', '$$x=3\\tag{outside}$$');
    window.lab.addFile('Other/第二章.md', '$$y=4\\tag{outside}$$');
    await window.lab.openFile('Physics/第三章.md');
  });
}

const reference = (page: Page, text: string) => page.locator('.reflo-reference:visible').filter({ hasText: text }).first();

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await seed(page);
});

test('explicitly named equations and figures preview with destination context and image base path', async ({ page }) => {
  await reference(page, '2.1.Gauss').hover();
  const popup = page.locator('.reflo-preview');
  await expect(popup.locator('mjx-container')).toHaveCount(1);
  await expect(popup.locator('mjx-merror')).toHaveCount(0);
  await expect(popup.locator('.reflo-preview-location')).toContainText('第二章');
  await popup.getByRole('button', { name: '展开上下文', exact: true }).click();
  await expect(popup.locator('.reflo-preview-context')).toContainText('公式前文');
  await expect(popup.locator('.reflo-preview-context')).toContainText('公式后文');
  await expect(popup.locator('.reflo-preview-context [data-render-path]').first()).toHaveAttribute('data-render-path', equationPath);
  await popup.getByRole('button', { name: '关闭预览', exact: true }).click();
  await reference(page, '图 2.1').hover();
  await expect(popup.locator('.reflo-preview-body')).toHaveAttribute('data-render-path', equationPath);
  await expect(popup.locator('img')).toHaveAttribute('src', 'diagram.png');
  await expect(popup).toContainText('第二章图片说明');
  expect(await page.evaluate(() => window.lab.cm.state.doc.toString())).toContain('@fig{第二章}{2.1}');
});

test('cross-note formula click opens a new tab and return restores the source tab once', async ({ page }) => {
  const original = await page.evaluate(() => ({ source: window.lab.cm.state.doc.toString(), cursor: window.lab.cm.state.selection.main.head }));
  await reference(page, '2.1.Gauss').click();
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe(equationPath);
  expect(await page.evaluate(() => window.lab.view.file.path)).toBe(sourcePath);
  expect(await page.evaluate(() => window.lab.leaves.map((leaf: any) => leaf.view.file.path))).toEqual([sourcePath, equationPath]);
  expect(await page.evaluate(() => ({ source: window.lab.cm.state.doc.toString(), cursor: window.lab.cm.state.selection.main.head }))).toEqual(original);
  await page.locator('.reflo-buoy-go:visible').click();
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe(sourcePath);
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
});

test('Live Preview keeps local and named references separate even when every note reuses the number', async ({ page }) => {
  await page.evaluate(() => {
    const { cm, replace } = window.lab;
    replace(0, cm.state.doc.length, '# 来源\n\n@{2.1.Gauss} 和 @{第二章}{2.1.Gauss}\n\n$$local=9\\tag{2.1.Gauss}$$');
  });
  const refs = page.locator('.cm-content .reflo-reference');
  await expect(refs).toHaveCount(2);
  const resolved = await page.evaluate(async () => ({
    local: (await window.lab.plugin.referenceTargets(window.lab.view.file.path, 'equation\u00002.1.Gauss')).map((t: any) => t.path),
    named: (await window.lab.plugin.referenceTargets(window.lab.view.file.path, 'equation\u00002.1.Gauss', '第二章')).map((t: any) => t.path),
  }));
  expect(resolved).toEqual({ local: [sourcePath], named: [equationPath] });
  await refs.nth(0).click();
  await expect.poll(() => page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(1);
  expect(await page.evaluate(() => window.lab.leaves.length)).toBe(1);
  await page.locator('.reflo-buoy-go:visible').click();
  await refs.nth(1).click();
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe(equationPath);
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(1);
});

test('unqualified references stay local and named lookup never enters subfolders or another folder', async ({ page }) => {
  await reference(page, 'duplicate').click();
  await expect(page.locator('.reflo-preview')).toContainText('当前笔记');
  await expect(page.locator('.reflo-candidate')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '跳到原文并留下返回浮标', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
  await page.keyboard.press('Escape');
  const paths = await page.evaluate(async () => {
    const path = window.lab.view.file.path;
    return {
      local: (await window.lab.plugin.referenceTargets(path, 'equation\u00002.1.Gauss')).map((c: any) => c.path),
      named: (await window.lab.plugin.referenceTargets(path, 'equation\u00002.1.Gauss', '第二章')).map((c: any) => c.path),
      nested: await window.lab.plugin.referenceTargets(path, 'equation\u0000outside', '补充'),
      outside: await window.lab.plugin.referenceTargets(path, 'equation\u0000outside', '第二章'),
      traversal: await window.lab.plugin.referenceTargets(path, 'equation\u0000outside', '../Other/第二章'),
    };
  });
  expect(paths).toEqual({ local: [], named: [equationPath], nested: [], outside: [], traversal: [] });
  await reference(page, 'outside').click();
  await expect(page.locator('.reflo-preview')).toContainText('当前笔记');
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
});

test('duplicate labels require a choice only within the explicitly named destination', async ({ page }) => {
  await page.evaluate(() => {
    const { cm, replace, modifyFile } = window.lab;
    replace(0, cm.state.doc.length, '# 来源\n\n@{附录}{duplicate}\n\n$$local=0\\tag{duplicate}$$');
    modifyFile('Physics/附录.md', '# 附录\n\n$$b=2\\tag{duplicate}$$\n\n## 后半段\n\n$$c=3\\tag{duplicate}$$');
  });
  await reference(page, 'duplicate').click();
  const popup = page.locator('.reflo-preview');
  await expect(popup.locator('.reflo-candidate')).toHaveCount(2);
  await expect(popup.locator('.reflo-candidate').filter({ hasText: '第一章' })).toHaveCount(0);
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
  await popup.locator('.reflo-candidate').filter({ hasText: '后半段' }).click();
  await expect(popup.locator('mjx-container')).toHaveCount(1);
  await expect(popup.locator('.reflo-preview-location')).toContainText('附录');
  await popup.getByRole('button', { name: '跳到原文并留下返回浮标', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('Physics/附录.md');
  await page.locator('.reflo-buoy-go:visible').click();
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe(sourcePath);
});

test('pinned named previews refresh edits but never substitute another same-number note after rename or delete', async ({ page }) => {
  await reference(page, '图 2.1').hover();
  const popup = page.locator('.reflo-preview');
  await expect(popup).toContainText('第二章图片说明');
  await popup.getByRole('button', { name: '固定此预览，留在旁边对照', exact: true }).click();
  await page.evaluate(() => window.lab.modifyFile('Physics/第二章.md', '# 改后的标题\n\n![新图](updated.png)\n@#fig{2.1} 更新后的图片说明'));
  await expect(popup).toContainText('更新后的图片说明');
  await page.evaluate(() => window.lab.renameFile('Physics/第二章.md', 'Physics/第二章修订.md'));
  await expect(popup).toContainText('第二章');
  await expect(popup.locator('img')).toHaveCount(0);
  await expect(popup.getByRole('button', { name: '跳到原文并留下返回浮标', exact: true })).toBeDisabled();
  await page.evaluate(() => window.lab.addFile('Physics/替代图.md', '![替代图](replacement.png)\n@#fig{2.1} 替代图片说明'));
  await expect(popup).not.toContainText('替代图片说明');
  await expect(popup.getByRole('button', { name: '跳到原文并留下返回浮标', exact: true })).toBeDisabled();
  await page.evaluate(() => window.lab.renameFile('Physics/第二章修订.md', 'Physics/第二章.md'));
  await expect(popup).toContainText('更新后的图片说明');
  await expect(popup.locator('.reflo-preview-body')).toHaveAttribute('data-render-path', equationPath);
  await page.evaluate(() => window.lab.deleteFile('Physics/第二章.md'));
  await expect(popup.locator('img')).toHaveCount(0);
  await expect(popup.getByRole('button', { name: '跳到原文并留下返回浮标', exact: true })).toBeDisabled();
});

test('autocomplete stays local and never treats either group of a qualified reference as a local query', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { cm, suggest, view } = window.lab;
    window.lab.replace(cm.state.doc.length, cm.state.doc.length, '\n\n$$x=1\\tag{2.1.local}$$\n\n@{2.1.}');
    const line = cm.state.doc.lines - 1;
    const trigger = suggest.onTrigger({ line, ch: 6 }, view.editor, view.file);
    const context = { ...trigger, editor: view.editor, file: view.file };
    suggest.context = context;
    const targets = await suggest.getSuggestions(context);
    const all = await suggest.getSuggestions({ ...context, query: '' });
    const match = targets.find((t: any) => t.label === '2.1.local');
    if (match) suggest.selectSuggestion(match);
    const inserted = cm.state.doc.line(cm.state.doc.lines).text;
    const qualified = '@{第二章}{2.1.Gauss}';
    window.lab.replace(cm.state.doc.length, cm.state.doc.length, '\n' + qualified);
    const qualifiedLine = cm.state.doc.lines - 1;
    const insideName = suggest.onTrigger({ line: qualifiedLine, ch: 4 }, view.editor, view.file);
    const insideLabel = suggest.onTrigger({ line: qualifiedLine, ch: qualified.length - 1 }, view.editor, view.file);
    return { labels: targets.map((t: any) => t.label), completed: inserted,
      allLabels: all.map((t: any) => t.label), insideName, insideLabel };
  });
  expect(result.labels).toEqual(['2.1.local']);
  expect(result.completed).toBe('@{2.1.local}');
  expect(result.allLabels).toEqual(['2.1.local']);
  expect(result.insideName).toBeNull(); expect(result.insideLabel).toBeNull();
});

test('Reading view explicitly named figures preserve their source association and new-tab return', async ({ page }) => {
  await page.evaluate(async () => {
    const { view, plugin } = window.lab;
    // Obsidian hides the source editor in Reading view. Leaving its full-height
    // mock visible pushes this fixture below the viewport and beneath its popup.
    window.lab.cm.dom.hidden = true;
    const el = view.contentEl.createDiv({ cls: 'test-reading markdown-preview-view' });
    el.style.padding = '24px 48px';
    el.textContent = '@fig{第二章}{2.1}';
    for (const process of plugin.processors) await process(el, { sourcePath: view.file.path, getSectionInfo: () => ({ lineStart: 2 }) });
    view.getMode = () => 'preview';
  });
  const ref = page.locator('.test-reading .reflo-reference');
  await ref.hover();
  await expect(page.locator('.reflo-preview')).toContainText('第二章图片说明');
  await ref.click();
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe(equationPath);
  expect(await page.evaluate(() => window.lab.view.file.path)).toBe(sourcePath);
  await page.locator('.reflo-buoy-go:visible').click();
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
});

test('Reading view matches a nonfirst repeated label by qualifier when only that fragment is rendered', async ({ page }) => {
  await page.evaluate(async () => {
    const { view, plugin, cm, replace, modifyFile } = window.lab;
    replace(0, cm.state.doc.length,
      '# 来源\n\n@fig{2.1} @fig{第二章}{2.1} @fig{第一章}{2.1}\n\n![本图](local.png)\n@#fig{2.1} 本篇图片说明');
    modifyFile('Physics/第一章.md', '![前章图](first.png)\n@#fig{2.1} 第一章图片说明');
    cm.dom.hidden = true;
    const el = view.contentEl.createDiv({ cls: 'test-reading markdown-preview-view' });
    el.style.padding = '24px 48px';
    // The postprocessor can receive only a rendered fragment of the section.
    // Its first text token is not the first same-number token in the source.
    el.textContent = '@fig{第二章}{2.1}';
    for (const process of plugin.processors) await process(el, { sourcePath: view.file.path, getSectionInfo: () => ({ lineStart: 2 }) });
    view.getMode = () => 'preview';
  });
  const refs = page.locator('.test-reading .reflo-reference');
  await expect(refs).toHaveCount(1);
  await refs.hover();
  await expect(page.locator('.reflo-preview')).toContainText('第二章图片说明');
  await expect(page.locator('.reflo-preview')).not.toContainText('本篇图片说明');
  await expect(page.locator('.reflo-preview-body')).toHaveAttribute('data-render-path', equationPath);
  await refs.click();
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe(equationPath);
  expect(await page.evaluate(() => window.lab.plugin.returnPoints()[0].from))
    .toBe(await page.evaluate(() => window.lab.cm.state.doc.toString().indexOf('@fig{第二章}')));
  await page.locator('.reflo-buoy-go:visible').click();
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
});

test('editing an equal-length qualifier at the same offset switches the preview and Shift-click selects only its label', async ({ page }) => {
  await page.evaluate(() => {
    const { cm, replace, modifyFile } = window.lab;
    replace(0, cm.state.doc.length, '# 来源\n\n@fig{第一章}{same}');
    modifyFile('Physics/第一章.md', '![第一章](first.png)\n@#fig{same} 第一章对应图片');
    modifyFile('Physics/第二章.md', '![第二章](second.png)\n@#fig{same} 第二章对应图片');
  });
  await reference(page, 'same').hover();
  await expect(page.locator('.reflo-preview')).toContainText('第一章对应图片');
  await page.locator('.reflo-preview-header').hover();
  await page.evaluate(() => {
    const { cm, replace } = window.lab;
    const at = cm.state.doc.toString().indexOf('第一章');
    replace(at, at + '第一章'.length, '第二章');
  });
  await reference(page, 'same').hover();
  await expect(page.locator('.reflo-preview')).toContainText('第二章对应图片');
  await expect(page.locator('.reflo-preview')).not.toContainText('第一章对应图片');
  await expect(page.locator('.reflo-preview-body')).toHaveAttribute('data-render-path', equationPath);
  await reference(page, 'same').click({ modifiers: ['Shift'] });
  expect(await page.evaluate(() => {
    const { cm } = window.lab;
    return cm.state.doc.sliceString(cm.state.selection.main.from, cm.state.selection.main.to);
  })).toBe('same');
  expect(await page.evaluate(() => window.lab.cm.state.doc.toString())).toContain('@fig{第二章}{same}');
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
});

test('switching the same editor between identical-length notes rebinds the explicit destination folder', async ({ page }) => {
  await page.evaluate(async () => {
    const { addFile, openFile } = window.lab;
    const shared = '# 来源\n\n@fig{第二章}{same}';
    addFile('BookA/来源.md', shared); addFile('BookB/来源.md', shared);
    addFile('BookA/第二章.md', '![A](a.png)\n@#fig{same} A 文件夹图片');
    addFile('BookB/第二章.md', '![B](b.png)\n@#fig{same} B 文件夹图片');
    await openFile('BookA/来源.md');
  });
  await reference(page, 'same').hover();
  await expect(page.locator('.reflo-preview')).toContainText('A 文件夹图片');
  await page.getByRole('button', { name: '关闭预览', exact: true }).click();
  await page.evaluate(async () => window.lab.openFile('BookB/来源.md'));
  await reference(page, 'same').hover();
  await expect(page.locator('.reflo-preview')).toContainText('B 文件夹图片');
  await expect(page.locator('.reflo-preview-body')).toHaveAttribute('data-render-path', 'BookB/第二章.md');
  await reference(page, 'same').click();
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('BookB/第二章.md');
  expect(await page.evaluate(() => window.lab.plugin.returnPoints()[0].path)).toBe('BookB/来源.md');
  await page.locator('.reflo-buoy-go:visible').click();
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('BookB/来源.md');
});

test('a stale sibling read cannot overwrite a newer modify event', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { plugin, app, files, modifyFile } = window.lab;
    const path = 'Physics/第二章.md';
    await plugin.getIndex(path);
    const originalRead = app.vault.cachedRead;
    const pending: Array<{ source: string; resolve: (source: string) => void }> = [];
    app.vault.cachedRead = (file: any) => file.path === path
      ? new Promise<string>(resolve => pending.push({ source: files.get(path).source, resolve }))
      : originalRead(file);
    try {
      modifyFile(path, '$$x=1\\tag{old}$$');
      const older = plugin.getIndex(path);
      modifyFile(path, '$$x=2\\tag{new}$$');
      const newer = plugin.getIndex(path);
      const count = pending.length;
      // The newest disk read completes first; the older request arrives last.
      pending[1].resolve(pending[1].source);
      const fresh = await newer;
      pending[0].resolve(pending[0].source);
      const staleRequest = await older;
      const current = await plugin.getIndex(path);
      return { count, fresh: fresh.targets.map((t: any) => t.label),
        staleRequest: staleRequest.targets.map((t: any) => t.label),
        current: current.targets.map((t: any) => t.label) };
    } finally { app.vault.cachedRead = originalRead; }
  });
  expect(result).toEqual({ count: 2, fresh: ['new'], staleRequest: ['new'], current: ['new'] });
});

test('opening and editing a sibling while its old disk read is pending keeps the live content', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { plugin, app, files, modifyFile, addPane } = window.lab;
    const path = 'Physics/第二章.md';
    await plugin.getIndex(path);
    const originalRead = app.vault.cachedRead;
    let finish!: (source: string) => void;
    app.vault.cachedRead = (file: any) => file.path === path
      ? new Promise<string>(resolve => { finish = resolve; }) : originalRead(file);
    try {
      const disk = '$$x=1\\tag{disk}$$';
      modifyFile(path, disk);
      const stale = plugin.getIndex(path);
      const pane = addPane(path);
      pane.cm.dispatch({ changes: { from: 0, to: pane.cm.state.doc.length, insert: '$$x=2\\tag{live}$$' } });
      finish(disk);
      const completed = await stale;
      const live = await plugin.getIndex(path);
      // Close the editor to check that the old read did not poison the cache
      // which will be used by subsequent hover previews of this sibling.
      pane.cm.destroy(); pane.view.contentEl.remove();
      const cached = await plugin.getIndex(path);
      return { completed: completed.targets.map((t: any) => t.label),
        live: live.targets.map((t: any) => t.label), cached: cached.targets.map((t: any) => t.label) };
    } finally { app.vault.cachedRead = originalRead; }
  });
  expect(result).toEqual({ completed: ['live'], live: ['live'], cached: ['live'] });
});

test('mobile explicitly named references reopen after dismissal and keep compact cross-note returns', async ({ page }) => {
  await page.goto('/?mobile');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.setViewportSize({ width: 412, height: 915 });
  await seed(page);
  await reference(page, '图 2.1').click();
  const popup = page.locator('.reflo-mobile-preview');
  await expect(popup).toContainText('第二章图片说明');
  await popup.getByRole('button', { name: '关闭预览', exact: true }).click();
  await expect(page.locator('.reflo-mobile-preview,.reflo-mobile-preview-tab')).toHaveCount(0);
  await reference(page, '图 2.1').click();
  await expect(popup).toContainText('第二章图片说明');
  await popup.getByRole('button', { name: '跳到原文并留下返回浮标', exact: true }).click();
  await expect(page.locator('.reflo-mobile-preview,.reflo-mobile-preview-tab')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe(equationPath);
  expect(await page.evaluate(() => window.lab.view.file.path)).toBe(sourcePath);
  await expect(page.locator('.reflo-mobile-buoy:visible')).toHaveText('↩ 1');
  await page.locator('.reflo-mobile-buoy:visible').click();
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe(sourcePath);
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
});
