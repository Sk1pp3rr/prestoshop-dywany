import { expect, test } from './fixtures';

const analyticsHost =
  /(^|\.)(google-analytics\.com|googletagmanager\.com|analytics\.google\.com)$/i;

test('strona główna sklepu się ładuje', async ({ page }) => {
  const response = await page.goto('/');

  expect(response, 'brak odpowiedzi HTTP').not.toBeNull();
  expect(response!.status(), 'strona główna zwróciła błąd HTTP').toBeLessThan(400);
  await expect(page.locator('body')).toBeVisible();
  await expect(page).toHaveTitle(/.+/);
});

test('test nie wysyła ruchu do Google Analytics', async ({ page }) => {
  const blocked: string[] = [];
  page.on('requestfailed', (request) => {
    if (analyticsHost.test(new URL(request.url()).hostname)) {
      blocked.push(request.url());
    }
  });

  await page.goto('/');
  await page.evaluate(async () => {
    await fetch('https://www.googletagmanager.com/gtag/js?id=G-E2ETEST').catch(() => undefined);
    await fetch('https://www.google-analytics.com/g/collect?v=2&tid=G-E2ETEST').catch(() => undefined);
  });

  expect(blocked.length, 'Playwright powinien zablokować żądania do GA4').toBeGreaterThanOrEqual(2);
});
