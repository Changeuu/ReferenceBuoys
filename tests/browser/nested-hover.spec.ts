import { expect, test, type Page } from '@playwright/test';

const cards = (page: Page) => page.locator('.reflo-preview');
const named = (page: Page, title: string) => cards(page).filter({
  has: page.locator('.reflo-preview-identity strong').filter({ hasText: title }),
});

async function openChapter(page: Page, mobile = false) {
  await page.goto(mobile ? '/?mobile' : '/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(() => {
    const { cm, replace, addFile, plugin } = window.lab;
    plugin.settings.hoverDelay = 30;
    plugin.settings.previewWidth = 360;
    addFile('电动力学/电介质.md', '# 电位移矢量\n\n利用 [[场方程#高斯定理|高斯定理]] 和 @{2.13} 求解。\n\n'
      + '# 其他内容\n\n$$Y=2\\tag{2.13}$$');
    addFile('电动力学/场方程.md', '# 高斯定理\n\n通过闭合曲面的电通量见 @{2.13}。\n\n'
      + '# 积分形式\n\n$$\\oint_{\\partial V}\\mathbf D\\cdot d\\mathbf S=Q\\tag{2.13}$$');
    // A lookup relative to the active editor would pick the wrong note and equation.
    addFile('场方程.md', '# 高斯定理\n\nWrong folder.\n\n$$Z=3\\tag{2.13}$$');
    replace(0, cm.state.doc.length, '# 静电场\n\n参阅 [[电动力学/电介质#电位移矢量|电位移矢量]]。\n\n$$X=1\\tag{2.13}$$');
    cm.dispatch({ selection: { anchor: 0 } });
  });
  const trigger = page.locator('#editor .cm-hmd-internal-link').first();
  if (mobile) await trigger.tap();
  else await trigger.hover();
  const chapter = named(page, '电位移矢量');
  await expect(chapter.locator('.reflo-preview-link')).toHaveCount(2);
  return chapter;
}

test.describe('desktop preview links', () => {
  test.use({ viewport: { width: 1680, height: 900 } });

  test('a deliberate hover can continue through two more levels without replacing the parent or switching tabs', async ({ page }, info) => {
    const chapter = await openChapter(page);
    await chapter.getByText('高斯定理', { exact: true }).hover();
    // Longer than the editor hover setting, shorter than the nested delay.
    await page.waitForTimeout(180);
    await expect(cards(page)).toHaveCount(1);
    const theorem = named(page, '高斯定理');
    await expect(theorem).toContainText('通过闭合曲面');
    await theorem.locator('.reflo-preview-link').hover();
    const equation = named(page, '式 2.13');
    await expect(equation.locator('mjx-assistive-mml')).toContainText('Q');
    await equation.locator('.reflo-preview-header').hover();
    // The pointer is outside both ancestors for longer than the ordinary close grace period.
    await page.waitForTimeout(420);
    await expect(cards(page)).toHaveCount(3);
    await expect(chapter).toBeVisible();
    await expect(theorem).toBeVisible();
    await expect(equation).toBeVisible();
    if (process.env.RB_SCREENSHOTS) {
      const clip = await cards(page).evaluateAll(els => {
        const rects = els.map(el => el.getBoundingClientRect());
        const x = Math.max(0, Math.min(...rects.map(r => r.left)) - 24);
        const y = Math.max(0, Math.min(...rects.map(r => r.top)) - 8);
        return { x, y, width: Math.min(innerWidth, Math.max(...rects.map(r => r.right)) + 24) - x,
          height: Math.min(innerHeight, Math.max(...rects.map(r => r.bottom)) + 24) - y };
      });
      await page.screenshot({ path: info.outputPath('nested.png'), clip });
    }
    await equation.getByRole('button', { name: '关闭预览', exact: true }).click();
    await theorem.locator('.reflo-preview-header').hover();
    await expect(cards(page)).toHaveCount(2);
    await expect(chapter).toBeVisible();
    expect(await page.evaluate(() => [window.lab.leaves.length, window.lab.plugin.returnPoints().length,
      window.lab.cm.state.selection.main.head])).toEqual([1, 0, 0]);
  });

  test('passing over a link or clicking it cancels the delayed child and preserves same-window history', async ({ page }) => {
    const chapter = await openChapter(page);
    const link = chapter.getByText('高斯定理', { exact: true });
    await link.hover();
    await chapter.locator('.reflo-preview-link').filter({ hasText: '2.13' }).hover();
    await chapter.locator('.reflo-preview-header').hover();
    await page.waitForTimeout(1050);
    await expect(cards(page)).toHaveCount(1);
    await link.click();
    const theorem = named(page, '高斯定理');
    await expect(theorem).toContainText('通过闭合曲面');
    await theorem.locator('.reflo-history-back').click();
    await expect(chapter).toBeVisible();
    await page.waitForTimeout(1050);
    await expect(cards(page)).toHaveCount(1);
    await expect(chapter.locator('.reflo-history-forward')).toBeEnabled();
  });

  test('a child opened from expanded context can be pinned and read after its parent closes', async ({ page }) => {
    const chapter = await openChapter(page);
    const pin = '固定此预览，留在旁边对照';
    await chapter.getByRole('button', { name: pin }).click();
    await chapter.locator('.reflo-context-toggle').click();
    const context = chapter.locator('.reflo-preview-context');
    await expect(context).toHaveAttribute('aria-busy', 'false');
    await context.locator('.reflo-preview-link').filter({ hasText: '2.13' }).first().hover();
    const equation = named(page, '式 2.13');
    await expect(equation.locator('mjx-assistive-mml')).toContainText('Y');
    await equation.getByRole('button', { name: pin }).click();
    await chapter.getByRole('button', { name: '关闭预览', exact: true }).click();
    await page.mouse.move(2, 2);
    await page.waitForTimeout(450);
    await expect(cards(page)).toHaveCount(1);
    await expect(equation).toBeVisible();
    await equation.getByRole('button', { name: '关闭预览', exact: true }).click();
    await expect(cards(page)).toHaveCount(0);
  });

  test('leaving a link during an asynchronous note lookup prevents a late child from appearing', async ({ page }) => {
    const chapter = await openChapter(page);
    await page.evaluate(() => {
      const lab = window.lab, read = lab.plugin.getIndex.bind(lab.plugin);
      lab.plugin.getIndex = async (path: string, retain?: boolean) => {
        if (path === '电动力学/场方程.md' && !lab.finishNestedRead) {
          await new Promise<void>(resolve => { lab.finishNestedRead = resolve; });
        }
        return read(path, retain);
      };
    });
    await chapter.getByText('高斯定理', { exact: true }).hover();
    await expect.poll(() => page.evaluate(() => Boolean(window.lab.finishNestedRead))).toBe(true);
    await chapter.locator('.reflo-preview-header').hover();
    await page.evaluate(() => window.lab.finishNestedRead());
    await page.waitForTimeout(450);
    await expect(cards(page)).toHaveCount(1);
    await expect(chapter).toBeVisible();
  });
});

test.describe('mobile preview links', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('even with a mouse, hovering never adds a child and tapping still navigates the same panel', async ({ page }) => {
    const chapter = await openChapter(page, true);
    const link = chapter.getByText('高斯定理', { exact: true });
    await link.hover();
    await page.waitForTimeout(1100);
    await expect(cards(page)).toHaveCount(1);
    await expect(chapter).toBeVisible();
    await link.tap();
    await expect(named(page, '高斯定理')).toContainText('通过闭合曲面');
    await expect(cards(page)).toHaveCount(1);
  });
});

test('a narrow desktop can follow five levels, Escape removes only the last and leaving closes the branch', async ({page}) => {
  await page.setViewportSize({width: 720, height: 780});
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(() => {
    const {cm, replace, plugin} = window.lab;
    plugin.settings.hoverDelay = 30;
    const sections = Array.from({length: 5}, (_, i) => '# Level ' + i + '\n\nSee [[#Level ' + ((i+1)%5) + '|next]]').join('\n\n');
    replace(0, cm.state.doc.length, '[[#Level 0]]\n\n'+sections);
    cm.dispatch({selection: {anchor: cm.state.doc.length}});
  });
  await page.locator('#editor .cm-hmd-internal-link').first().hover();
  for (let i = 0; i < 4; i++) {
    const link = named(page, 'Level ' + i).getByText('next', {exact:true});
    await link.hover();
    await expect(named(page, 'Level ' + (i+1))).toBeInViewport({ratio:0.98});
    await expect(cards(page)).toHaveCount(i+2);
    expect(await link.evaluate(el => el.matches(':hover'))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(cards(page)).toHaveCount(4);
  await expect(named(page,'Level 3')).toBeVisible();
  await page.mouse.move(2, 2);
  await expect(cards(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
});

test('clicking an already previewed link still navigates the parent history', async ({page}) => {
  const chapter = await openChapter(page);
  const link = chapter.getByText('高斯定理', { exact: true });
  await link.hover();
  await expect(cards(page)).toHaveCount(2);
  await link.click();
  await expect(cards(page)).toHaveCount(1);
  const theorem = named(page, '高斯定理');
  await expect(theorem).toContainText('通过闭合曲面');
  await theorem.locator('.reflo-history-back').click();
  await expect(chapter).toBeVisible();
  await expect(chapter.locator('.reflo-nested-source')).toHaveCount(0);
});

test('jumping from an inner window opens the correct note once and leaves one return buoy', async ({page}) => {
  const chapter = await openChapter(page);
  await chapter.getByText('高斯定理', { exact:true }).hover();
  const theorem = named(page, '高斯定理');
  await theorem.locator('.reflo-preview-link').hover();
  const equation = named(page, '式 2.13');
  await expect(equation.locator('mjx-assistive-mml')).toContainText('Q');
  await equation.getByRole('button', { name:'跳到原文并留下返回浮标' }).click();
  await expect(cards(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('电动力学/场方程.md');
  expect(await page.evaluate(() => [window.lab.leaves.length, window.lab.plugin.returnPoints().length])).toEqual([2, 1]);
  await page.locator('.reflo-buoy-go:visible').click();
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveViewOfType() === window.lab.view)).toBe(true);
});

test('scrolls and unloading cancel pending hovers in an otherwise stationary window', async ({page}) => {
  const chapter = await openChapter(page);
  const ref = chapter.getByText('高斯定理', { exact: true });
  await ref.hover();
  await page.mouse.wheel(0, 90);
  await page.waitForTimeout(820);
  await expect(cards(page)).toHaveCount(1);
  await chapter.locator('.reflo-preview-header').hover();
  await ref.hover();
  await expect(cards(page)).toHaveCount(2);
  await named(page, '高斯定理').locator('.reflo-preview-link').hover();
  await page.evaluate(() => window.lab.plugin.onunload());
  await page.waitForTimeout(820);
  await expect(cards(page)).toHaveCount(0);
});
