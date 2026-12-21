import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const trackerPath = path.resolve(
  __dirname,
  '../../shop/modules/ps_ga4analytics/views/js/ga4-tracker.js',
);
const trackerSource = fs.readFileSync(trackerPath, 'utf8');

function createStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

function createCookieJar() {
  const jar = new Map();
  return {
    get() {
      return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    set(raw) {
      const parts = String(raw).split(';').map((p) => p.trim());
      const [nameValue, ...attrs] = parts;
      const eq = nameValue.indexOf('=');
      if (eq < 0) return;
      const name = nameValue.slice(0, eq).trim();
      const val = nameValue.slice(eq + 1);
      const isExpired = attrs.some((a) => {
        const lower = a.toLowerCase();
        return lower === 'max-age=0' || lower.startsWith('expires=thu, 01 jan 1970');
      });
      if (isExpired || val === '') {
        jar.delete(name);
      } else {
        jar.set(name, val);
      }
    },
    names() {
      return [...jar.keys()];
    },
    rawMap() {
      return jar;
    },
  };
}

function createElement(tag, registry) {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();
  const children = [];

  const el = {
    tagName: String(tag).toUpperCase(),
    id: '',
    type: '',
    textContent: '',
    value: '',
    checked: false,
    async: false,
    src: '',
    parentNode: null,
    dataset: {},
    style: {},
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      contains(c) { return classes.has(c); },
      toggle(c, force) {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      },
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') {
        el.id = String(v);
        registry.set(el.id, el);
      }
      if (k.startsWith('data-')) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        el.dataset[key] = String(v);
      }
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatchEvent(evt) {
      const eventObj = Object.assign({ type: evt.type, target: el, currentTarget: el, preventDefault() {} }, evt);
      const list = listeners.get(eventObj.type) || [];
      list.forEach((fn) => fn.call(el, eventObj));
    },
    click() {
      el.dispatchEvent({ type: 'click', target: el });
    },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      if (child.id) registry.set(child.id, child);
      return child;
    },
    remove() {
      if (el.id) registry.delete(el.id);
      if (el.parentNode) {
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
      }
    },
    children,
    set innerHTML(html) {
      el._innerHTML = String(html);
      const idMatches = String(html).matchAll(/id="([^"]+)"/g);
      for (const m of idMatches) {
        const subId = m[1];
        if (!registry.has(subId)) {
          const sub = createElement('div', registry);
          sub.setAttribute('id', subId);
          if (subId === 'gdpr-opt-analytics' && html.includes('id="gdpr-opt-analytics" checked')) {
            sub.checked = true;
          }
          if (subId === 'gdpr-opt-marketing' && html.includes('id="gdpr-opt-marketing" checked')) {
            sub.checked = true;
          }
          children.push(sub);
          sub.parentNode = el;
        }
      }
    },
    get innerHTML() {
      return el._innerHTML || '';
    },
  };
  return el;
}

function createBrowserEnv({
  config = {},
  search = '',
  hostname = 'sklep.example.edu.pl',
  protocol = 'https:',
  cookies = [],
  storedConsent = null,
  localStorageSeed = {},
  sessionStorageSeed = {},
  runInlineDefault = true,
} = {}) {
  const registry = new Map();
  const cookieJar = createCookieJar();
  cookies.forEach((c) => cookieJar.set(c));

  const localStorage = createStorage();
  Object.entries(localStorageSeed).forEach(([k, v]) => localStorage.setItem(k, v));
  if (storedConsent) {
    localStorage.setItem('mosquito_cookie_consent_v2', JSON.stringify(storedConsent));
  }

  const sessionStorage = createStorage();
  Object.entries(sessionStorageSeed).forEach(([k, v]) => sessionStorage.setItem(k, v));

  const head = createElement('head', registry);
  const body = createElement('body', registry);
  const docListeners = new Map();
  const windowListeners = new Map();
  const psListeners = new Map();

  const document = {
    readyState: 'complete',
    head,
    body,
    get cookie() {
      return cookieJar.get();
    },
    set cookie(v) {
      cookieJar.set(v);
    },
    createElement: (tag) => createElement(tag, registry),
    getElementById: (id) => registry.get(id) || null,
    querySelector: (selector) => {
      const m = selector.match(/^script\[data-ga4-loader="([^"]+)"\]$/);
      if (m) {
        return head.children.find(
          (c) => c.tagName === 'SCRIPT' && c.getAttribute('data-ga4-loader') === m[1],
        ) || null;
      }
      return null;
    },
    addEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    dispatchClick(target) {
      const list = docListeners.get('click') || [];
      list.forEach((fn) => fn({ type: 'click', target }));
    },
  };

  class CustomEventMock {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const prestashop = {
    on(evt, fn) {
      const list = psListeners.get(evt) || [];
      list.push(fn);
      psListeners.set(evt, list);
    },
    emit(evt, payload) {
      const list = psListeners.get(evt) || [];
      list.forEach((fn) => fn(payload));
    },
  };

  const window = {
    location: { search, hostname, protocol, href: `${protocol}//${hostname}/${search}` },
    localStorage,
    sessionStorage,
    document,
    prestashop,
    CustomEvent: CustomEventMock,
    dataLayer: [],
    addEventListener(type, fn) {
      const list = windowListeners.get(type) || [];
      list.push(fn);
      windowListeners.set(type, list);
    },
    dispatchEvent(evt) {
      const list = windowListeners.get(evt.type) || [];
      list.forEach((fn) => fn(evt));
    },
    __MSQ_GA4_CONFIG__: config,
  };
  window.gtag = function () {
    window.dataLayer.push(Array.from(arguments));
  };

  if (runInlineDefault) {
    window.gtag('consent', 'default', {
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      analytics_storage: 'denied',
      functionality_storage: 'granted',
      security_storage: 'granted',
      wait_for_update: 500,
    });
  }

  const ctx = vm.createContext({
    window,
    document,
    URLSearchParams,
    console,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Object,
    Array,
    JSON,
    RegExp,
    encodeURIComponent,
    decodeURIComponent,
  });

  vm.runInContext(trackerSource, ctx, { filename: 'ga4-tracker.js' });

  return { window, document, cookieJar, localStorage, sessionStorage, head, body, prestashop, registry };
}

function findDataLayerCalls(dataLayer, cmd, sub) {
  return dataLayer.filter((entry) => entry[0] === cmd && (sub === undefined || entry[1] === sub));
}

test('W3: basic mode sets denied defaults, writes zero cookies, skips gtag.js, and queues view_item before consent', () => {
  const env = createBrowserEnv({
    config: {
      measurementId: 'G-TEST123456',
      consentMode: 'basic',
      currency: 'PLN',
      pageEvents: [
        {
          name: 'view_item',
          params: {
            currency: 'PLN',
            value: 199.99,
            items: [{ item_id: '101', item_name: 'Sukienka Lena', price: 199.99, quantity: 1 }],
          },
        },
      ],
    },
  });

  const defaults = findDataLayerCalls(env.window.dataLayer, 'consent', 'default');
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0][2].analytics_storage, 'denied');
  assert.equal(defaults[0][2].ad_storage, 'denied');
  assert.equal(defaults[0][2].ad_user_data, 'denied');
  assert.equal(defaults[0][2].ad_personalization, 'denied');

  assert.equal(env.cookieJar.names().length, 0);
  assert.equal(env.head.children.length, 0);
  assert.equal(findDataLayerCalls(env.window.dataLayer, 'event', 'view_item').length, 0);
  assert.equal(env.window.__MSQ_GA4_TRACKER__.getPendingEvents().length, 1);
  assert.ok(env.document.getElementById('gdpr-cookie-banner'));
});

test('W3: clicking Accept All updates consent, loads gtag.js, and flushes queued view_item', () => {
  const env = createBrowserEnv({
    config: {
      measurementId: 'G-TEST123456',
      consentMode: 'basic',
      currency: 'PLN',
      pageEvents: [
        {
          name: 'view_item',
          params: {
            currency: 'PLN',
            value: 249.0,
            items: [{ item_id: '42', item_name: 'Sukienka Midi', price: 249.0, quantity: 1 }],
          },
        },
      ],
    },
  });

  env.document.getElementById('gdpr-btn-accept').click();

  const updates = findDataLayerCalls(env.window.dataLayer, 'consent', 'update');
  assert.equal(updates.length, 1);
  assert.deepEqual({ ...updates[0][2] }, {
    analytics_storage: 'granted',
    ad_storage: 'granted',
    ad_user_data: 'granted',
    ad_personalization: 'granted',
  });

  const scripts = env.head.children.filter((el) => el.tagName === 'SCRIPT');
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].src, 'https://www.googletagmanager.com/gtag/js?id=G-TEST123456');

  const events = findDataLayerCalls(env.window.dataLayer, 'event', 'view_item');
  assert.equal(events.length, 1);
  assert.equal(events[0][2].currency, 'PLN');
  assert.equal(events[0][2].value, 249);
  assert.equal(events[0][2].items[0].item_id, '42');
  assert.equal(env.document.getElementById('gdpr-cookie-banner'), null);
  assert.ok(env.document.getElementById('gdpr-cookie-reopen'));
});

test('W3: granular Settings allow analytics only without marketing signals', () => {
  const env = createBrowserEnv({
    config: { measurementId: 'G-TEST123456', consentMode: 'basic', currency: 'PLN' },
  });

  const settingsBtn = env.document.getElementById('gdpr-btn-settings');
  settingsBtn.click();
  assert.equal(settingsBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(env.document.getElementById('gdpr-cookie-options').classList.contains('is-open'), true);

  env.document.getElementById('gdpr-opt-analytics').checked = true;
  env.document.getElementById('gdpr-opt-marketing').checked = false;
  env.document.getElementById('gdpr-btn-save').click();

  const updates = findDataLayerCalls(env.window.dataLayer, 'consent', 'update');
  assert.equal(updates.length, 1);
  assert.deepEqual({ ...updates[0][2] }, {
    analytics_storage: 'granted',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
  });
});

test('W3: rejecting or revoking consent disables GA4 and deletes _ga, _ga_*, _gid cookies', () => {
  const env = createBrowserEnv({
    config: { measurementId: 'G-TEST123456', consentMode: 'basic', currency: 'PLN' },
    cookies: ['_ga=GA1.1.123.456', '_ga_TEST123456=GS1.1.789', '_gid=GA1.2.111', 'PrestaShop-keep=abc'],
    storedConsent: { essential: true, analytics: true, marketing: true },
  });

  env.document.getElementById('gdpr-cookie-reopen').click();
  env.document.getElementById('gdpr-btn-essential').click();

  assert.equal(env.window['ga-disable-G-TEST123456'], true);
  assert.equal(env.cookieJar.names().includes('_ga'), false);
  assert.equal(env.cookieJar.names().includes('_ga_TEST123456'), false);
  assert.equal(env.cookieJar.names().includes('_gid'), false);
  assert.equal(env.cookieJar.names().includes('PrestaShop-keep'), true);
});

test('W3: updateCart emits add_to_cart and remove_from_cart based on quantity deltas', () => {
  const env = createBrowserEnv({
    config: {
      measurementId: 'G-TEST123456',
      consentMode: 'basic',
      currency: 'PLN',
      cartSnapshot: {
        '10:1': {
          quantity: 1,
          item: { item_id: '10', item_name: 'Bluzka Silk', price: 120, quantity: 1 },
        },
      },
    },
    storedConsent: { essential: true, analytics: true, marketing: false },
  });

  env.prestashop.emit('updateCart', {
    resp: {
      cart: {
        products: [
          {
            id_product: 10,
            id_product_attribute: 1,
            name: 'Bluzka Silk',
            cart_quantity: 3,
            price_wt: 120,
            price_without_reduction: 120,
            category_name: 'Bluzki',
            attributes_small: 'M',
          },
        ],
      },
    },
  });

  let adds = findDataLayerCalls(env.window.dataLayer, 'event', 'add_to_cart');
  assert.equal(adds.length, 1);
  assert.equal(adds[0][2].value, 240);
  assert.equal(adds[0][2].items[0].quantity, 2);
  assert.equal(adds[0][2].items[0].item_variant, 'M');

  env.prestashop.emit('updateCart', {
    resp: {
      cart: {
        products: [
          {
            id_product: 10,
            id_product_attribute: 1,
            name: 'Bluzka Silk',
            cart_quantity: 1,
            price_wt: 120,
            price_without_reduction: 120,
            category_name: 'Bluzki',
            attributes_small: 'M',
          },
        ],
      },
    },
  });

  const removes = findDataLayerCalls(env.window.dataLayer, 'event', 'remove_from_cart');
  assert.equal(removes.length, 1);
  assert.equal(removes[0][2].value, 240);
  assert.equal(removes[0][2].items[0].quantity, 2);
});

test('W3: updatedProduct updates active variant and fallback add-to-cart reads quantity_wanted', () => {
  const env = createBrowserEnv({
    config: {
      measurementId: 'G-TEST123456',
      consentMode: 'basic',
      currency: 'PLN',
      currentProduct: {
        item: { item_id: '77', item_name: 'Komplet Linen', price: 299, quantity: 1, item_variant: 'S' },
        combinations: {
          '5': { item: { item_id: '77', item_name: 'Komplet Linen', price: 299, quantity: 1, item_variant: 'L' } },
        },
      },
    },
    storedConsent: { essential: true, analytics: true, marketing: false },
  });

  const details = env.document.createElement('div');
  details.setAttribute('id', 'product-details');
  details.setAttribute('data-product', JSON.stringify({ id_product: 77, id_product_attribute: 5 }));
  env.body.appendChild(details);

  const qtyInput = env.document.createElement('input');
  qtyInput.setAttribute('id', 'quantity_wanted');
  qtyInput.value = '2';
  env.body.appendChild(qtyInput);

  env.prestashop.emit('updatedProduct', {});
  assert.equal(env.window.__MSQ_GA4_TRACKER__.getCurrentProduct().item.item_variant, 'L');

  env.prestashop.emit('updateCart', { reason: { linkAction: 'add-to-cart' } });
  const adds = findDataLayerCalls(env.window.dataLayer, 'event', 'add_to_cart');
  assert.equal(adds.length, 1);
  assert.equal(adds[0][2].value, 598);
  assert.equal(adds[0][2].items[0].item_variant, 'L');
  assert.equal(adds[0][2].items[0].quantity, 2);
});

test('W3: deduplicates begin_checkout in sessionStorage and purchase by transaction_id in localStorage', () => {
  const checkoutEvt = {
    name: 'begin_checkout',
    dedupeKey: 'begin_checkout_99_abc',
    params: { currency: 'PLN', value: 150, items: [{ item_id: '1', price: 150, quantity: 1 }] },
  };
  const purchaseEvt = {
    name: 'purchase',
    dedupeKey: 'purchase_ORDER1234',
    params: {
      transaction_id: 'ORDER1234',
      currency: 'PLN',
      value: 169.99,
      items: [{ item_id: '1', price: 150, quantity: 1 }],
    },
  };

  const env1 = createBrowserEnv({
    config: {
      measurementId: 'G-TEST123456',
      consentMode: 'basic',
      currency: 'PLN',
      pageEvents: [checkoutEvt, purchaseEvt],
    },
    storedConsent: { essential: true, analytics: true, marketing: false },
  });

  assert.equal(findDataLayerCalls(env1.window.dataLayer, 'event', 'begin_checkout').length, 1);
  assert.equal(findDataLayerCalls(env1.window.dataLayer, 'event', 'purchase').length, 1);

  // Ponowne wywołanie na tym samym sessionStorage/localStorage (np. F5)
  env1.window.__MSQ_GA4_TRACKER__.pushEvent(checkoutEvt.name, checkoutEvt.params, checkoutEvt.dedupeKey);
  env1.window.__MSQ_GA4_TRACKER__.pushEvent(purchaseEvt.name, purchaseEvt.params, purchaseEvt.dedupeKey);

  assert.equal(findDataLayerCalls(env1.window.dataLayer, 'event', 'begin_checkout').length, 1);
  assert.equal(findDataLayerCalls(env1.window.dataLayer, 'event', 'purchase').length, 1);
});

test('W3/W4: supports ?ga_debug=1 and marks or suppresses internal test traffic', () => {
  const envDebug = createBrowserEnv({
    search: '?ga_debug=1&traffic_type=internal',
    config: {
      measurementId: 'G-TEST123456',
      consentMode: 'basic',
      suppressTestTraffic: true,
      currency: 'PLN',
    },
    storedConsent: { essential: true, analytics: true, marketing: false },
  });

  assert.equal(envDebug.window.__MSQ_GA4_TRACKER__.isDebugMode(), true);
  assert.equal(envDebug.window.__MSQ_GA4_TRACKER__.isTestTraffic(), true);
  envDebug.window.__MSQ_GA4_TRACKER__.pushEvent('view_item', { currency: 'PLN', value: 100, items: [] });
  const dbgEvt = findDataLayerCalls(envDebug.window.dataLayer, 'event', 'view_item')[0][2];
  assert.equal(dbgEvt.debug_mode, true);
  assert.equal(dbgEvt.traffic_type, 'internal');
  assert.equal(dbgEvt.is_test_traffic, 'true');

  // Test traffic without debug is suppressed from loading gtag.js when suppressTestTraffic=true
  const envSuppressed = createBrowserEnv({
    config: {
      measurementId: 'G-TEST123456',
      consentMode: 'basic',
      suppressTestTraffic: true,
      isTestTraffic: true,
      currency: 'PLN',
    },
  });
  envSuppressed.document.getElementById('gdpr-btn-accept').click();
  assert.equal(envSuppressed.head.children.length, 0);
});

test('W3: advanced consent mode loads gtag.js immediately with denied default', () => {
  const env = createBrowserEnv({
    config: {
      measurementId: 'G-TEST123456',
      consentMode: 'advanced',
      currency: 'PLN',
      pageEvents: [{ name: 'view_item', params: { currency: 'PLN', value: 99, items: [] } }],
    },
  });

  assert.equal(findDataLayerCalls(env.window.dataLayer, 'consent', 'default')[0][2].analytics_storage, 'denied');
  assert.equal(findDataLayerCalls(env.window.dataLayer, 'event', 'view_item').length, 1);
});

test('D5: emits and deduplicates sign_up event after HTTP 302 registration redirect', () => {
  const signupEvent = {
    name: 'sign_up',
    dedupeKey: 'sign_up_501',
    params: { method: 'registration_form' },
  };
  const env = createBrowserEnv({
    config: {
      measurementId: 'G-TEST123456',
      consentMode: 'basic',
      currency: 'PLN',
      pageEvents: [signupEvent],
    },
    storedConsent: { essential: true, analytics: true, marketing: false },
  });

  const signups = findDataLayerCalls(env.window.dataLayer, 'event', 'sign_up');
  assert.equal(signups.length, 1);
  assert.equal(signups[0][2].method, 'registration_form');

  env.window.__MSQ_GA4_TRACKER__.pushEvent(signupEvent.name, signupEvent.params, signupEvent.dedupeKey);
  assert.equal(findDataLayerCalls(env.window.dataLayer, 'event', 'sign_up').length, 1);
});

test('D5: emits add_promo_to_cart only for discounted products with discount metadata', () => {
  const env = createBrowserEnv({
    config: {
      measurementId: 'G-TEST123456',
      consentMode: 'basic',
      currency: 'PLN',
      controller: 'pricesdrop',
      cartSnapshot: {},
    },
    storedConsent: { essential: true, analytics: true, marketing: false },
  });

  env.prestashop.emit('updateCart', {
    resp: {
      cart: {
        products: [
          {
            id_product: 201,
            id_product_attribute: 0,
            name: 'Sukienka Promo',
            cart_quantity: 2,
            price_wt: 170,
            price_without_reduction: 200,
            category_name: 'Sukienki',
            attributes_small: 'S',
          },
          {
            id_product: 202,
            id_product_attribute: 0,
            name: 'Sukienka Regularna',
            cart_quantity: 1,
            price_wt: 250,
            price_without_reduction: 250,
            category_name: 'Sukienki',
          },
        ],
      },
    },
  });

  const adds = findDataLayerCalls(env.window.dataLayer, 'event', 'add_to_cart');
  assert.equal(adds.length, 2);

  const promoAdds = findDataLayerCalls(env.window.dataLayer, 'event', 'add_promo_to_cart');
  assert.equal(promoAdds.length, 1);
  assert.equal(promoAdds[0][2].item_id, '201');
  assert.equal(promoAdds[0][2].value, 340);
  assert.equal(promoAdds[0][2].currency, 'PLN');
  assert.equal(promoAdds[0][2].discount_amount, 60);
  assert.equal(promoAdds[0][2].discount_percent, 15);
  assert.equal(promoAdds[0][2].quantity, 2);
  assert.equal(promoAdds[0][2].promotion_source, 'prices_drop');
});

test('D5: emits promo_banner_click with beacon transport when clicking inside a banner link', () => {
  const env = createBrowserEnv({
    config: {
      measurementId: 'G-TEST123456',
      consentMode: 'basic',
      currency: 'PLN',
    },
    storedConsent: { essential: true, analytics: true, marketing: false },
  });

  const link = env.document.createElement('a');
  link.setAttribute('href', '/pl/promocje');
  link.setAttribute('data-ga4-banner', 'home_promo_bestsellery');
  link.setAttribute('data-ga4-banner-name', 'Bestsellery i promocje Mosquito');
  link.setAttribute('data-ga4-banner-slot', 'home_promo_banner');
  link.className = 'banner msq-promo-banner';

  const img = env.document.createElement('img');
  link.appendChild(img);
  env.body.appendChild(link);

  env.document.dispatchClick(img);

  const bannerEvents = findDataLayerCalls(env.window.dataLayer, 'event', 'promo_banner_click');
  assert.equal(bannerEvents.length, 1);
  assert.equal(bannerEvents[0][2].banner_id, 'home_promo_bestsellery');
  assert.equal(bannerEvents[0][2].banner_name, 'Bestsellery i promocje Mosquito');
  assert.equal(bannerEvents[0][2].banner_slot, 'home_promo_banner');
  assert.equal(bannerEvents[0][2].target_url, '/pl/promocje');
  assert.equal(bannerEvents[0][2].transport_type, 'beacon');
});
