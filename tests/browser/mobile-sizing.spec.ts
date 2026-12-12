import { expect, test, type Locator, type Page } from '@playwright/test';

test.use({ viewport: { width: 1100, height: 800 }, isMobile: true, hasTouch: true });

test.beforeEach(async ({ page }) => {
  await page.goto('/?mobile');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(() => {
    const sum = (length: number) => Array.from({ length }, (_, i) => `a_{${i + 1}}`).join('+');
    const text = [
      '# 分屏阅读', '对照 @{1.1}、@{1.2} 和 @{1.3}。', '下面用三个不同长度的式子来推导。',
      '$$E=mc^2\\tag{1.1}$$', `$$S=${sum(16)}\\tag{1.2}$$`, `$$T=${sum(52)}\\tag{1.3}$$`
    ].join('\n\n');
    window.lab.replace(0, window.lab.cm.state.doc.length, text);
    window.lab.cm.dispatch({ selection: { anchor: 0 } });
  });
});

async function resizeWithTouch(page: Page, button: Locator, dx: number, dy: number) {
  const rect = (await button.boundingBox())!;
  const start = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    for (let step = 1; step <= 8; step++) {
      const point = { x: start.x + dx * step / 8, y: start.y + dy * step / 8 };
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
}

test('formula cards grow with the rendered math, cap at the viewport and keep the ends reachable', async ({ page }) => {
  const card = page.locator('.reflo-mobile-preview');
  const body = card.locator('.reflo-preview-body');
  const open = async (label: string) => {
    await page.getByRole('button', { name: `（式 ${label}）`, exact: true }).tap();
    await expect(card.locator('.reflo-preview-identity strong')).toHaveText(`式 ${label}`);
    await expect(card.locator('.reflo-formula-reference-copy')).toHaveCount(1);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    return (await card.boundingBox())!.width;
  };
  const short = await open('1.1');
  const medium = await open('1.2');
  expect(medium).toBeGreaterThan(short + 60);
  expect(medium).toBeLessThan(1084);
  expect(await body.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(2);
  await card.screenshot({ path: '.qa/mobile-auto-width.png', animations: 'disabled' });
  await card.getByRole('button', { name: '展开上下文' }).tap();
  await expect(card.locator('.reflo-preview-context')).toBeVisible();
  expect((await card.boundingBox())!.width).toBeGreaterThanOrEqual(medium - 1);
  await expect(card.locator('.reflo-context-target .reflo-formula-reference-copy')).toBeInViewport({ ratio: .9 });
  await card.screenshot({ path: '.qa/mobile-auto-context.png', animations: 'disabled' });
  await card.getByRole('button', { name: '收起上下文' }).tap();
  await expect(card.locator('.reflo-preview-context')).toBeHidden();
  const long = await open('1.3');
  expect(long).toBe(1084);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await card.boundingBox())!.width).toBe(374);
  await card.screenshot({ path: '.qa/mobile-narrow-math.png', animations: 'disabled' });
  const left = await body.evaluate(el => el.querySelector('mjx-math')!.getBoundingClientRect().left - el.getBoundingClientRect().left);
  expect(left).toBeGreaterThanOrEqual(-1);
  await body.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  expect(await body.evaluate(el => el.scrollLeft)).toBeGreaterThan(400);
  await expect(card.locator('.reflo-formula-reference-copy')).toBeInViewport({ ratio: .95 });
  await expect(card.getByRole('button', { name: '关闭预览' })).toBeInViewport();
  const phoneShort = await open('1.1');
  expect(phoneShort).toBeGreaterThanOrEqual(296);
  expect(phoneShort).toBeLessThan(355);
  await card.getByRole('button', { name: '放大预览' }).tap();
  await expect.poll(async () => (await card.boundingBox())!.width).toBe(374);
  await card.getByRole('button', { name: '还原大小' }).tap();
  await expect.poll(async () => (await card.boundingBox())!.width).toBe(phoneShort);
});

test('touch resizing, maximizing, restoring, rotation and reopening have independent sizes', async ({ page }) => {
  const reference = page.getByRole('button', { name: '（式 1.1）', exact: true });
  await reference.tap();
  const card = page.locator('.reflo-mobile-preview');
  await expect(card.locator('mjx-container')).toHaveCount(1);
  const compact = (await card.boundingBox())!;
  const resize = card.getByRole('button', { name: '放大预览' });
  await resizeWithTouch(page, resize, 95, -105);
  await expect(card).toHaveClass(/is-sized/);
  await expect(card).not.toHaveClass(/is-expanded|is-pinned/);
  const custom = (await card.boundingBox())!;
  expect(custom.width).toBeGreaterThan(compact.width + 150);
  expect(custom.height).toBeGreaterThan(compact.height + 90);
  await resize.tap();
  await expect(card).toHaveClass(/is-expanded/);
  const large = (await card.boundingBox())!;
  expect(large.width).toBeGreaterThan(custom.width);
  expect(large.height).toBeGreaterThan(custom.height);
  await card.getByRole('button', { name: '还原大小' }).tap();
  await page.setViewportSize({ width: 360, height: 340 });
  await expect.poll(async () => (await card.boundingBox())!.width).toBeLessThanOrEqual(344);
  await expect(card.getByRole('button', { name: '关闭预览' })).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect.poll(async () => (await card.boundingBox())!.width).toBe(custom.width);
  expect((await card.boundingBox())!.height).toBe(custom.height);
  await card.getByRole('button', { name: '关闭预览' }).tap();
  await reference.tap();
  await expect.poll(async () => (await card.boundingBox())!.width).toBe(compact.width);
  await expect(card).not.toHaveClass(/is-sized/);
});
