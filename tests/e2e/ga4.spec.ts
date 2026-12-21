import { expect, type Page, test } from '@playwright/test';

async function interceptGoogleAnalytics(page: Page): Promise<void> {
  await page.route(/https?:\/\/([a-z0-9-]+\.)?(googletagmanager\.com|google-analytics\.com)\//i, (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
}

async function readDataLayer(page: Page): Promise<unknown[][]> {
  return page.evaluate(() => {
    const dl = (window as unknown as { dataLayer?: unknown[] }).dataLayer ?? [];
    return dl.map((entry) => (Array.isArray(entry) ? entry : Array.from(entry as ArrayLike<unknown>)));
  });
}

test('W3: baner Consent Mode v2 nie zapisuje cookies _ga przed zgodą i wysyła consent update', async ({ page }) => {
  await interceptGoogleAnalytics(page);
  await page.goto('/');

  const banner = page.locator('#gdpr-cookie-banner');
  await expect(banner).toBeVisible();

  const cookiesBefore = await page.context().cookies();
  expect(cookiesBefore.some((c) => /^(_ga($|_)|_gid$|_gat($|_))/.test(c.name))).toBe(false);

  const dlBefore = await readDataLayer(page);
  const consentDefault = dlBefore.find((entry) => entry[0] === 'consent' && entry[1] === 'default');
  expect(consentDefault).toBeTruthy();
  expect((consentDefault?.[2] as Record<string, string>)?.analytics_storage).toBe('denied');
  expect((consentDefault?.[2] as Record<string, string>)?.ad_storage).toBe('denied');
  expect((consentDefault?.[2] as Record<string, string>)?.ad_user_data).toBe('denied');
  expect((consentDefault?.[2] as Record<string, string>)?.ad_personalization).toBe('denied');

  await page.locator('#gdpr-btn-accept').click();
  await expect(banner).toBeHidden();

  const dlAfter = await readDataLayer(page);
  const consentUpdate = dlAfter.find((entry) => entry[0] === 'consent' && entry[1] === 'update');
  expect(consentUpdate).toBeTruthy();
  expect((consentUpdate?.[2] as Record<string, string>)?.analytics_storage).toBe('granted');
});

test('W3: zdarzenia e-commerce view_item, add_to_cart i begin_checkout trafiają do dataLayer z value, currency i items', async ({ page }) => {
  await interceptGoogleAnalytics(page);
  await page.goto('/?traffic_type=internal');

  await page.locator('#gdpr-btn-accept').click();

  const firstProductLink = page.locator('article.js-product-miniature .product-title a').first();
  await expect(firstProductLink).toBeVisible();
  await firstProductLink.click();
  await page.waitForLoadState('domcontentloaded');

  const dlProduct = await readDataLayer(page);
  const viewItem = dlProduct.find((entry) => entry[0] === 'event' && entry[1] === 'view_item');
  expect(viewItem, 'brak zdarzenia view_item na karcie produktu').toBeTruthy();
  const viewParams = viewItem?.[2] as { currency?: string; value?: number; items?: unknown[]; traffic_type?: string };
  expect(viewParams.currency).toBeTruthy();
  expect(typeof viewParams.value).toBe('number');
  expect(Array.isArray(viewParams.items) && viewParams.items.length > 0).toBe(true);
  expect(viewParams.traffic_type).toBe('internal');

  const addBtn = page.locator('button[data-button-action="add-to-cart"]');
  if (await addBtn.isEnabled()) {
    await addBtn.click();
    await expect(page.locator('#blockcart-modal')).toBeVisible();

    const dlCart = await readDataLayer(page);
    const addToCart = dlCart.find((entry) => entry[0] === 'event' && entry[1] === 'add_to_cart');
    expect(addToCart, 'brak zdarzenia add_to_cart po dodaniu do koszyka').toBeTruthy();
    const addParams = addToCart?.[2] as { currency?: string; value?: number; items?: unknown[] };
    expect(addParams.currency).toBeTruthy();
    expect(typeof addParams.value).toBe('number');
    expect(Array.isArray(addParams.items) && addParams.items.length > 0).toBe(true);

    await page.locator('#blockcart-modal a.btn-primary').click();
    await page.locator('.cart-detailed-actions a.btn-primary').click();
    await page.waitForLoadState('domcontentloaded');

    const dlCheckout = await readDataLayer(page);
    const beginCheckout = dlCheckout.find((entry) => entry[0] === 'event' && entry[1] === 'begin_checkout');
    expect(beginCheckout, 'brak zdarzenia begin_checkout na stronie zamówienia').toBeTruthy();
    const checkoutParams = beginCheckout?.[2] as { currency?: string; value?: number; items?: unknown[] };
    expect(checkoutParams.currency).toBeTruthy();
    expect(typeof checkoutParams.value).toBe('number');
    expect(Array.isArray(checkoutParams.items) && checkoutParams.items.length > 0).toBe(true);
  }
});
