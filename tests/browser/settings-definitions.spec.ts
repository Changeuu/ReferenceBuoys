import { expect, test } from '@playwright/test';

for (const mobile of [false, true]) {
  test(`searchable settings retain the controls and saved data on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
    await page.goto(mobile ? '/?mobile' : '/');
    await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    const definitions = await page.evaluate(() => window.lab.showSettings('declarative'));
    const names = definitions.map((row: { name: string }) => row.name);
    expect(names).toContain('正文长公式横向滚动');
    expect(names.includes('手写笔阅读模式')).toBe(mobile);
    expect(names.includes('悬浮等待时间')).toBe(!mobile);
    expect(definitions.find((row: { name: string }) => row.name === '选中转换').aliases).toContain('生成模板');
    await expect(page.getByRole('button', { name: '新建模板组' })).toBeVisible();
    await page.getByRole('checkbox', { name: '正文长公式横向滚动' }).uncheck();
    expect(await page.evaluate(async () => (await window.lab.reloadSettings()).bodyMathScroll)).toBe(false);
  });
}
