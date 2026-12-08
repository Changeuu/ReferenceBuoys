import { test, expect } from '@playwright/test';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test('popout context keeps its document, detached page rendering and foreign-realm text selection', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(async () => {
    const { plugin, cm, view, replace, MarkdownRenderer } = window.lab;
    replace(0, cm.state.doc.length, '# Part\n\nForeign paragraph with selectable text.\n\n'
      + Array.from({ length: 30 }, (_, n) => `Foreign ${n}: ${'Reading content. '.repeat(30)}\n\n`).join(''));
    const frame = document.createElement('iframe'); frame.id = 'popout';
    Object.assign(frame.style, { width: '840px', height: '760px', position: 'fixed', top: '0', left: '0', zIndex: '99999' });
    document.body.appendChild(frame);
    const win = frame.contentWindow!, doc = win.document;
    (window as any).installObsidianDOMHelpers(win);
    const styles: Promise<void>[] = [];
    for (const source of document.querySelectorAll('link[rel="stylesheet"], style')) {
      const imported = doc.importNode(source, true);
      if (imported.tagName === 'LINK') styles.push(new Promise<void>(resolve => imported.addEventListener('load', () => resolve(), { once: true })));
      doc.head.appendChild(imported);
    }
    await Promise.all(styles);
    const trigger = doc.body.createEl('button', { text: 'Open popout preview' });
    const original = MarkdownRenderer.render;
    window.lab.popoutRender = { held: false, doc };
    MarkdownRenderer.render = async function (...args: any[]) {
      const root: HTMLElement = args[2], hold = window.lab.popoutRender;
      if (root.classList.contains('reflo-context-page') && !hold.held) {
        hold.held = true; hold.correctDocument = root.ownerDocument === doc; hold.detached = !root.isConnected;
        await new Promise<void>(resolve => { hold.resume = resolve; });
      }
      return original.apply(this, args);
    };
    await plugin.previews.open(trigger, { kind: 'heading', label: 'Part', key: 'heading\u0000Part', linkpath: '' },
      { path: view.file.path, from: 0, to: 0, cm, view });
  });
  const frame = page.frameLocator('#popout'), card = frame.locator('.reflo-preview');
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: '固定此预览，留在旁边对照', exact: true }).click();
  await card.getByRole('button', { name: '展开上下文', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.lab.popoutRender.held)).toBe(true);
  expect(await page.evaluate(() => ({ doc: window.lab.popoutRender.correctDocument, detached: window.lab.popoutRender.detached })))
    .toEqual({ doc: true, detached: true });
  await expect(card.locator('.reflo-context-page')).toHaveCount(0);
  await page.evaluate(() => window.lab.popoutRender.resume());
  const reader = card.locator('.reflo-preview-context');
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  const paragraph = reader.getByText('Foreign paragraph with selectable text.', { exact: true });
  await expect(paragraph).toBeVisible();
  const box = await paragraph.evaluate(el => {
    const range = el.ownerDocument.createRange(); range.selectNodeContents(el);
    const rect = range.getBoundingClientRect();
    return { x: rect.left, y: rect.top + rect.height / 2, right: rect.right };
  });
  // The frame sits at the main viewport origin; account for its border.
  const offset = await page.locator('#popout').evaluate(el => ({ x: el.getBoundingClientRect().left + el.clientLeft, y: el.getBoundingClientRect().top + el.clientTop }));
  await page.mouse.move(offset.x + box.x + 2, offset.y + box.y);
  await page.mouse.down();
  await page.mouse.move(offset.x + box.right - 2, offset.y + box.y, { steps: 10 });
  await page.mouse.up();
  expect(await paragraph.evaluate(el => el.ownerDocument.getSelection()?.toString())).toContain('paragraph');
  expect(await page.evaluate(() => {
    const el = window.lab.popoutRender.doc.querySelector('.reflo-context-page p');
    return { foreign: !(el instanceof HTMLElement), safe: el.instanceOf(HTMLElement), owner: el.ownerDocument === window.lab.popoutRender.doc };
  })).toEqual({ foreign: true, safe: true, owner: true });
  await card.getByRole('button', { name: '关闭预览', exact: true }).click();
  await expect(card).toHaveCount(0);
});

for (const mobile of [false, true]) test(`legacy clipboard fallback preserves focus and selection (${mobile ? 'mobile' : 'desktop'})`, async ({ page }) => {
  await page.goto(mobile ? '/?mobile' : '/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(async () => {
    const { plugin, cm, view, replace } = window.lab;
    replace(0, cm.state.doc.length, '# Copy\n\n$$E=mc^2\\tag{1.2}$$\n\nSelected context.');
    const trigger = document.body.createEl('button', { text: 'Open reference' });
    await plugin.previews.open(trigger, { kind: 'equation', label: '1.2', key: 'equation\u00001.2' },
      { path: view.file.path, from: 0, to: 0, cm, view });
  });
  const card = page.locator('.reflo-preview');
  const point = card.getByRole('button', { name: '复制公式引用：1.2', exact: true });
  await expect(point).toBeAttached();
  await point.focus();
  await page.evaluate(async () => {
    await navigator.clipboard.writeText('COPY_SENTINEL');
    const selected = document.querySelector('.reflo-preview strong')!;
    const range = document.createRange(); range.selectNodeContents(selected);
    const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    window.lab.fallback = { focus: document.activeElement, selection: selection.toString() };
    Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: () => Promise.reject(new Error('Legacy WebView')) });
    const original = document.execCommand.bind(document);
    document.execCommand = (command: string) => {
      const input = document.querySelector<HTMLTextAreaElement>('.reflo-clipboard-fallback')!;
      window.lab.fallback.used = command === 'copy';
      window.lab.fallback.hiddenByCSS = getComputedStyle(input).position === 'fixed' && getComputedStyle(input).left === '-10000px';
      return original(command);
    };
  });
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('@{1.2}');
  expect(await page.evaluate(() => {
    const f = window.lab.fallback;
    return { used: f.used, css: f.hiddenByCSS, focus: document.activeElement === f.focus, selection: document.getSelection()?.toString() === f.selection };
  })).toEqual({ used: true, css: true, focus: true, selection: true });
  await expect(page.locator('.reflo-clipboard-fallback')).toHaveCount(0);
});
