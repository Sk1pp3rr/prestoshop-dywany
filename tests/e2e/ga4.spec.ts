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
  await page.goto('/pl/?traffic_type=internal');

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

test('D5: kliknięcie baneru na stronie głównej emituje promo_banner_click', async ({ page }) => {
  await interceptGoogleAnalytics(page);
  await page.goto('/pl/?traffic_type=internal');
  await page.locator('#gdpr-btn-accept').click();

  const banner = page.locator('a[data-ga4-banner], a.msq-promo-banner, a.msq-hero-link').first();
  await expect(banner).toBeVisible();
  await banner.evaluate((el) => {
    el.addEventListener('click', (evt) => evt.preventDefault(), { once: true });
  });
  await banner.click();

  const dl = await readDataLayer(page);
  const bannerClick = dl.find((entry) => entry[0] === 'event' && entry[1] === 'promo_banner_click');
  expect(bannerClick, 'brak zdarzenia promo_banner_click').toBeTruthy();
  const params = bannerClick?.[2] as Record<string, unknown>;
  expect(params.banner_id).toBeTruthy();
  expect(params.banner_slot).toBeTruthy();
  expect(params.transport_type).toBe('beacon');
});

test('D5: dodanie produktu promocyjnego emituje add_to_cart oraz add_promo_to_cart', async ({ page }) => {
  await interceptGoogleAnalytics(page);
  await page.goto('/pl/?traffic_type=internal');
  await page.locator('#gdpr-btn-accept').click();

  const promoLink = page.locator('.msq-specials-section article.js-product-miniature .product-title a').first();
  let productLink = promoLink;
  if ((await promoLink.count()) === 0) {
    await page.goto('/pl/promocje?traffic_type=internal');
    productLink = page.locator('article.js-product-miniature .product-title a').first();
  }
  await expect(productLink).toBeVisible();
  await productLink.click();
  await page.waitForLoadState('domcontentloaded');

  const addBtn = page.locator('button[data-button-action="add-to-cart"]');
  if (await addBtn.isEnabled()) {
    await addBtn.click();
    await expect(page.locator('#blockcart-modal')).toBeVisible();

    const dl = await readDataLayer(page);
    expect(dl.some((entry) => entry[0] === 'event' && entry[1] === 'add_to_cart')).toBe(true);
    const promoEvt = dl.find((entry) => entry[0] === 'event' && entry[1] === 'add_promo_to_cart');
    expect(promoEvt, 'brak zdarzenia add_promo_to_cart dla produktu w promocji').toBeTruthy();
    const promoParams = promoEvt?.[2] as { discount_amount?: number; currency?: string; value?: number };
    expect((promoParams.discount_amount ?? 0) > 0).toBe(true);
    expect(promoParams.currency).toBeTruthy();
    expect(typeof promoParams.value).toBe('number');
  }
});

test('D5: rejestracja nowego klienta emituje kluczowe zdarzenie sign_up po przekierowaniu HTTP 302', async ({ page }) => {
  await interceptGoogleAnalytics(page);
  const email = `e2e.${Date.now()}@example.com`;
  const password = `Test-${Date.now()}-Aa9!`;

  await page.goto('/');
  await page.locator('#gdpr-btn-accept').click();
  await page.locator('#_desktop_user_info a[href*="/logowanie"]').click();
  await page.locator('a[data-link-action="display-register-form"]').click();

  const form = page.locator('#customer-form');
  await expect(form).toBeVisible();
  await form.locator('#field-firstname').fill('Anna');
  await form.locator('#field-lastname').fill('Testowa');
  await form.locator('#field-email').fill(email);
  await form.locator('#field-password').fill(password);
  await form.locator('input[name="psgdpr"]').check();
  await form.locator('input[name="customer_privacy"]').check();
  await form.locator('button[data-link-action="save-customer"]').click();

  await expect(page.locator('#_desktop_user_info a.logout')).toBeVisible();

  const dl = await readDataLayer(page);
  const signUp = dl.find((entry) => entry[0] === 'event' && entry[1] === 'sign_up');
  expect(signUp, 'brak zdarzenia sign_up po rejestracji klienta').toBeTruthy();
  const params = signUp?.[2] as { method?: string; traffic_type?: string };
  expect(params.method).toBe('registration_form');
  expect(params.traffic_type).toBe('internal');
});
