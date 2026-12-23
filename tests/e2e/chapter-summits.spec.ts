import { expect, test, type Page } from '@playwright/test';

async function openSummits(page: Page) {
  await page.goto('/demo/index.html?scenario=summits');
  await expect(page.locator('#status-text')).toContainText('Running: Summits', { timeout: 20_000 });
  await resampled(page);
}
/** The support readout fills in when the worker returns. */
const resampled = (page: Page) => expect(page.locator('#summits-support')).toContainText('% of 200 resamples', { timeout: 30_000 });
const support = async (page: Page) => Number.parseInt((await page.locator('#summits-support').textContent())!, 10);
const clusters = async (page: Page) => Number.parseInt((await page.locator('#summits-clusters').textContent())!, 10);

test.describe('Summits chapter', () => {
  test('both studies look split at one threshold; more participants expose the false split', async ({ page }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await openSummits(page);
    expect(await clusters(page)).toBe(2);

    await page.getByRole('radio', { name: 'Study A' }).check();
    await resampled(page);
    expect(await clusters(page)).toBe(2);
    expect(await support(page)).toBeGreaterThanOrEqual(99);

    await page.getByRole('radio', { name: 'Study B' }).check();
    await page.getByRole('radio', { name: '48' }).check();
    await resampled(page);
    expect(await support(page)).toBeLessThan(50);

    await page.getByLabel('Show the constructed truth').check();
    await expect(page.locator('.film-corner-tr')).toContainText('One summit');
    await expect(page.locator('.summits-plot [data-summit]')).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test('the skyline line, the slider and the cortex share one threshold', async ({ page }) => {
    await openSummits(page);
    const canvas = page.locator('.summits-cortex canvas'), before = await canvas.screenshot();
    const line = page.locator('.summits-plot [role="slider"]');
    await line.focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press('PageDown');
    await expect(page.locator('.film-corner-tr')).not.toContainText('Threshold0.80');
    const value = Number(await line.getAttribute('aria-valuenow'));
    expect(value).toBeLessThan(0.6);
    expect(Number(await page.locator('#summits-threshold').inputValue())).toBeCloseTo(value, 1);
    expect(await clusters(page)).toBe(1);
    await page.waitForTimeout(250);
    expect((await canvas.screenshot()).equals(before)).toBe(false);
  });

  test('choosing another summit asks the question again', async ({ page }) => {
    await openSummits(page);
    const other = page.locator('.summits-plot [data-summit][aria-pressed="false"]').first(), id = await other.getAttribute('data-summit');
    await other.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator(`.summits-plot [data-summit="${id}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.summits-plot [aria-pressed="true"]')).toHaveCount(2);
    await expect(page.locator('#summits-b')).toHaveValue(id!);
    await resampled(page);
  });
});
