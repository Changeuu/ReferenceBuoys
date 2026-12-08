import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });
const multi = readFileSync(new URL('../fixtures/multi-tag.tex', import.meta.url), 'utf8').replace(/\r\n/g, '\n').trim();
const points = '.reflo-formula-reference-copy';

interface Sample {
  sourcePath?: string;
  destinationPath?: string;
  label?: string;
  markdown?: string;
  heading?: boolean;
}
async function open(page: Page, sample: Sample = {}) {
  const sourcePath = sample.sourcePath ?? 'Physics/第一章.md';
  const destinationPath = sample.destinationPath ?? sourcePath;
  const label = sample.label ?? '1.1.Gauss';
  const markdown = sample.markdown ?? `# Section\n\nBEFORE_COPY $x+1$\n\n$$E=mc^2\\tag{${label}}$$\n\nAFTER_COPY`;
  await page.evaluate(async ({ sourcePath, destinationPath, label, markdown, heading }) => {
    const { addFile, openFile, plugin, cm, view } = window.lab;
    addFile(sourcePath, markdown);
    if (destinationPath !== sourcePath) addFile(destinationPath, '# Reading note\n\nKeep this reading position.');
    await openFile(destinationPath);
    cm.dispatch({ selection: { anchor: 0 } }); cm.focus();
    const trigger = document.body.createEl('button', { text: 'TEST_OPEN_FORMULA', cls: 'test-formula-copy-source' });
    Object.assign(trigger.style, { position: 'fixed', top: '100px', left: '100px' });
    const ref = heading
      ? { kind: 'heading', label: 'Section', key: 'heading\u0000Section', linkpath: sourcePath }
      : { kind: 'equation', label, key: `equation\u0000${label}`,
        noteName: sourcePath === destinationPath ? undefined : sourcePath.split('/').at(-1)!.replace(/\.md$/i, '') };
    await plugin.previews.open(trigger, ref, { path: destinationPath, from: 0, to: 0, cm, view });
  }, { sourcePath, destinationPath, label, markdown, heading: sample.heading });
  const card = page.locator('.reflo-preview');
  await expect(card).toBeVisible();
  if (!(await card.getAttribute('class'))?.includes('reflo-mobile-preview')) {
    await card.getByRole('button', { name: '固定此预览，留在旁边对照', exact: true }).click();
  }
  return card;
}
async function copy(page: Page, point: Locator, expected: string, method: 'click' | 'Enter' | 'Space' = 'click') {
  await page.evaluate(() => navigator.clipboard.writeText('__reference_point_sentinel__'));
  if (method === 'click') await point.click();
  else { await point.focus(); await page.keyboard.press(method); }
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
}
async function snapshot(page: Page) {
  return page.evaluate(() => ({
    text: window.lab.cm.state.doc.toString(), path: window.lab.view.file.path,
    cursor: window.lab.cm.state.selection.toJSON(), buoys: window.lab.plugin.returnPoints().length,
  }));
}

test.beforeEach(async ({ page }) => {
  await page.goto('/'); await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
});

test('a real formula tag has one small reference-copy control, with mouse and keyboard activation', async ({ page }) => {
  const card = await open(page);
  const original = await snapshot(page);
  const point = card.getByRole('button', { name: '复制公式引用：1.1.Gauss', exact: true });
  await expect(card.locator(points)).toHaveCount(1);
  await expect(point).toHaveText(''); // The dot is CSS, never copied paragraph text.
  await copy(page, point, '@{1.1.Gauss}');
  await copy(page, point, '@{1.1.Gauss}', 'Enter');
  await copy(page, point, '@{1.1.Gauss}', 'Space');
  const geometry = await point.evaluate(button => {
    const box = button.getBoundingClientRect();
    const tag = button.parentElement!.querySelector('.reflo-formula-copy-cell')!.getBoundingClientRect();
    return { after: box.left >= tag.right, width: box.width, height: box.height };
  });
  expect(geometry.after).toBe(true); expect(geometry.width).toBeGreaterThanOrEqual(20);
  expect(geometry.height).toBeGreaterThanOrEqual(20);
  expect(await snapshot(page)).toEqual(original);
});

for (const expanded of [false, true]) {
  test(`a ${expanded ? 'continuous-context' : 'compact chapter'} preview copies an explicit sibling-note reference`, async ({ page }) => {
    const card = await open(page, { sourcePath: 'Physics/第二章.md', destinationPath: 'Physics/第三章.md', heading: true });
    if (expanded) await card.getByRole('button', { name: '展开上下文', exact: true }).click();
    const content = card.locator(expanded ? '.reflo-preview-context' : ':scope > .reflo-preview-body');
    await expect(content).not.toHaveAttribute('aria-busy', 'true');
    await expect(content.locator(points)).toHaveCount(1); // The untagged inline formula has no point.
    await copy(page, content.getByRole('button', { name: '复制公式引用：1.1.Gauss', exact: true }), '@{第二章}{1.1.Gauss}');
    const resolved = await page.evaluate(async () => {
      const { plugin, view } = window.lab;
      return (await plugin.referenceTargets(view.file.path, 'equation\u00001.1.Gauss', '第二章')).map((item: any) => item.path);
    });
    expect(resolved).toEqual(['Physics/第二章.md']);
  });
}

test('a focused derivation exposes only displayed tags; the full group copies each tag independently', async ({ page }) => {
  const card = await open(page, { label: '2.1.36', markdown: `# Section\n\n$$\n${multi}\n$$` });
  await expect(card.locator(points)).toHaveCount(1);
  await copy(page, card.getByRole('button', { name: '复制公式引用：2.1.36', exact: true }), '@{2.1.36}');
  await card.getByRole('button', { name: '展开上下文', exact: true }).click();
  await expect(card.locator(points)).toHaveCount(3);
  for (const label of ['2.1.34', '2.1.35', '2.1.36']) {
    await copy(page, card.getByRole('button', { name: `复制公式引用：${label}`, exact: true }), `@{${label}}`);
  }
  await card.getByRole('button', { name: '收起上下文', exact: true }).click();
  await expect(card.locator(points)).toHaveCount(1);
  await expect(card.locator('mjx-merror')).toHaveCount(0);
});

test('a pinned preview resolves against the current reading note and rejects unsupported cross-directory links', async ({ page }) => {
  const card = await open(page, { sourcePath: 'Physics/第二章.md' });
  const point = card.getByRole('button', { name: '复制公式引用：1.1.Gauss', exact: true });
  await copy(page, point, '@{1.1.Gauss}');
  await page.evaluate(async () => {
    window.lab.addFile('Physics/第三章.md', '# Another sibling'); await window.lab.openFile('Physics/第三章.md');
  });
  await copy(page, point, '@{第二章}{1.1.Gauss}');
  await page.evaluate(async () => {
    window.lab.addFile('Other/第三章.md', '# Outside folder'); await window.lab.openFile('Other/第三章.md');
    await navigator.clipboard.writeText('KEEP_EXISTING_CLIPBOARD');
  });
  await point.click();
  await expect.poll(() => page.evaluate(() => (window as any).notices.at(-1))).toContain('不在同一文件夹');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('KEEP_EXISTING_CLIPBOARD');
  await page.evaluate(() => window.lab.openFile('Physics/第二章.md'));
  await copy(page, point, '@{1.1.Gauss}');
});

test('same-folder filenames with spaces and a double md suffix preserve their exact target', async ({ page }) => {
  const card = await open(page, { sourcePath: 'Physics/Chapter 2.md.md', destinationPath: 'Physics/第三章.md', heading: true });
  await copy(page, card.getByRole('button', { name: '复制公式引用：1.1.Gauss', exact: true }), '@{Chapter 2.md.md}{1.1.Gauss}');
});

test('mixed selection copying preserves original formulas without copying control text or generated references', async ({ page }) => {
  const raw = '$$E=mc^2\\tag{1.1.Gauss}$$';
  const card = await open(page, { heading: true, markdown: `# Section\n\nBEFORE_COPY\n\n${raw}\n\nAFTER_COPY` });
  const body = card.locator(':scope > .reflo-preview-body');
  await expect(body.locator(points)).toHaveCount(1);
  const original = await snapshot(page);
  await body.evaluate(el => {
    const paragraphs = el.querySelectorAll('p'), range = el.ownerDocument.createRange();
    range.setStartBefore(paragraphs[0]); range.setEndAfter(paragraphs[paragraphs.length - 1]);
    const selection = el.ownerDocument.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    (el.closest('.reflo-preview') as HTMLElement).focus();
  });
  await page.evaluate(() => navigator.clipboard.writeText('__mixed_sentinel__'));
  await page.keyboard.press('Control+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('__mixed_sentinel__');
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text.replace(/\r\n/g, '\n').replace(/\n+/g, '\n').trim()).toBe(`BEFORE_COPY\n${raw}\nAFTER_COPY`);
  expect(text).not.toContain('复制公式'); expect(text).not.toContain('@{'); expect(text).not.toContain('•');
  expect(await snapshot(page)).toEqual(original);
});

test('literal code, untagged equations and unbound rendered math do not gain false controls', async ({ page }) => {
  const card = await open(page, { heading: true, markdown: '# Section\n\n`$$x=1\\tag{fake}$$`\n\n$$y=2$$\n\n$$z=3\\tag{real}$$' });
  await expect(card.locator(points)).toHaveCount(1);
  await expect(card.locator(points)).toHaveAttribute('data-label', 'real');
  await card.locator('.reflo-preview-body').evaluate(async el => {
    el.appendChild(window.lab.renderMath('q=4\\tag{unbound}', true)); await window.lab.finishRenderMath();
  });
  await expect(card.getByRole('button', { name: '复制公式引用：unbound', exact: true })).toHaveCount(0);
});

test('new context pages acquire controls, then release them when the preview closes', async ({ page }) => {
  test.setTimeout(45000);
  const chunks = Array.from({ length: 90 }, (_, i) => i === 60
    ? '$$x=60\\tag{later.60}$$' : `Paragraph ${i} ${'read further '.repeat(12)}`);
  const card = await open(page, { heading: true, markdown: ['# Section', '', '$$x=0\\tag{first.0}$$', '', ...chunks.flatMap(p => [p, ''])].join('\n') });
  await card.getByRole('button', { name: '展开上下文', exact: true }).click();
  const reader = card.locator('.reflo-preview-context');
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  let found = false;
  for (let i = 0; i < 60; i++) {
    const point = reader.getByRole('button', { name: '复制公式引用：later.60', exact: true });
    if (await point.count()) { await copy(page, point, '@{later.60}'); found = true; break; }
    await reader.hover(); await page.mouse.wheel(0, 700);
    await expect(reader).not.toHaveAttribute('aria-busy', 'true');
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
  expect(found).toBe(true);
  await card.getByRole('button', { name: '关闭预览', exact: true }).click();
  await expect(page.locator(points)).toHaveCount(0);
});

test('touch activation copies a tag without jumping, opening a new preview or changing the note', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true,
    permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  try {
    await page.goto('http://127.0.0.1:4178/?mobile=1');
    await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    const card = await open(page), original = await snapshot(page);
    const point = card.getByRole('button', { name: '复制公式引用：1.1.Gauss', exact: true });
    await expect(point).toBeVisible();
    await page.evaluate(() => navigator.clipboard.writeText('__touch_sentinel__'));
    await point.tap();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('@{1.1.Gauss}');
    await expect(page.locator('.reflo-preview')).toHaveCount(1);
    expect(await snapshot(page)).toEqual(original);
  } finally { await context.close(); }
});
