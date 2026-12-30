/*
 * Google Analytics 4 + Consent Mode v2 tracker dla PrestaShop 8.2 (Etap 2 – W3).
 *
 * Tryb domyślny ('basic'): przed wyrażeniem zgody nie są ładowane tagi GA4
 * ani zapisywane żadne pliki cookies (_ga, _ga_*, _gid, _gat).
 */
(function () {
  "use strict";

  var COOKIE_MAX_AGE = 60 * 60 * 24 * 180; // 180 dni
  var DEFAULT_STORAGE_KEY = "mosquito_cookie_consent_v2";
  var DEFAULT_COOKIE_NAME = "mosquito_cookie_consent";
  var DEBUG_SESSION_KEY = "msq_ga4_debug";
  var TRAFFIC_SESSION_KEY = "msq_ga4_traffic_type";
  var TRACKER_VERSION = "1.1.0";

  var config = window.__MSQ_GA4_CONFIG__ || {};
  var storageKey = config.storageKey || DEFAULT_STORAGE_KEY;
  var cookieName = config.cookieName || DEFAULT_COOKIE_NAME;
  var consentMode = config.consentMode === "advanced" ? "advanced" : "basic";
  var measurementId = typeof config.measurementId === "string" ? config.measurementId.trim() : "";

  var cartSnapshot = cloneMap(config.cartSnapshot || {});
  var currentProduct = config.currentProduct ? cloneObj(config.currentProduct) : null;
  var pendingEvents = [];
  var gtagLoaded = Boolean(window.__MSQ_GA4_GTAG_LOADED__);
  var pageEventsProcessed = false;

  window.dataLayer = window.dataLayer || [];
  if (typeof window.gtag !== "function") {
    window.gtag = function () {
      window.dataLayer.push(arguments);
    };
  }

  function cloneObj(obj) {
    if (!obj || typeof obj !== "object") {
      return obj;
    }
    try {
      return JSON.parse(JSON.stringify(obj));
    } catch (_err) {
      return obj;
    }
  }

  function cloneMap(map) {
    var copy = {};
    if (!map || typeof map !== "object") {
      return copy;
    }
    Object.keys(map).forEach(function (k) {
      copy[k] = cloneObj(map[k]);
    });
    return copy;
  }

  function round2(value) {
    var num = Number(value);
    if (!Number.isFinite(num)) {
      return 0;
    }
    return Math.round(num * 100) / 100;
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeStorageGet(storage, key) {
    try {
      return storage ? storage.getItem(key) : null;
    } catch (_err) {
      return null;
    }
  }

  function safeStorageSet(storage, key, value) {
    try {
      if (storage) {
        storage.setItem(key, value);
      }
    } catch (_err) {
      // Ignoruj błędy dostępu (np. tryb prywatny / limit).
    }
  }

  function safeStorageRemove(storage, key) {
    try {
      if (storage) {
        storage.removeItem(key);
      }
    } catch (_err) {
      // Ignoruj błędy dostępu.
    }
  }

  function isDebugMode() {
    var query = new URLSearchParams((window.location && window.location.search) || "");
    var dbgParam = query.get("ga_debug");
    if (dbgParam === "1" || dbgParam === "true") {
      safeStorageSet(window.sessionStorage, DEBUG_SESSION_KEY, "1");
      return true;
    }
    if (dbgParam === "0" || dbgParam === "false") {
      safeStorageRemove(window.sessionStorage, DEBUG_SESSION_KEY);
      return Boolean(config.debugMode);
    }
    if (safeStorageGet(window.sessionStorage, DEBUG_SESSION_KEY) === "1") {
      return true;
    }
    return Boolean(config.debugMode);
  }

  function isTestTraffic() {
    var query = new URLSearchParams((window.location && window.location.search) || "");
    var ttParam = query.get("traffic_type");
    if (ttParam === "internal") {
      safeStorageSet(window.sessionStorage, TRAFFIC_SESSION_KEY, "internal");
      return true;
    }
    if (ttParam === "external") {
      safeStorageRemove(window.sessionStorage, TRAFFIC_SESSION_KEY);
      return Boolean(config.isTestTraffic);
    }
    if (safeStorageGet(window.sessionStorage, TRAFFIC_SESSION_KEY) === "internal") {
      return true;
    }
    return Boolean(config.isTestTraffic);
  }

  function readConsent() {
    var rawStorage = safeStorageGet(window.localStorage, storageKey);
    if (rawStorage) {
      try {
        var parsedStorage = JSON.parse(rawStorage);
        if (parsedStorage && parsedStorage.essential) {
          return parsedStorage;
        }
      } catch (_err) {
        // Fallback do cookie.
      }
    }

    var match = (document.cookie || "").match(new RegExp("(?:^|; )" + cookieName + "=([^;]*)"));
    if (match && match[1]) {
      try {
        var parsedCookie = JSON.parse(decodeURIComponent(match[1]));
        if (parsedCookie && parsedCookie.essential) {
          return parsedCookie;
        }
      } catch (_err) {
        return null;
      }
    }

    return null;
  }

  function deleteAnalyticsCookies() {
    var rawCookies = document.cookie ? document.cookie.split(";") : [];
    var host = (window.location && window.location.hostname) || "";
    var domainVariants = [""];

    if (host && host !== "localhost" && !/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      domainVariants.push(host);
      domainVariants.push("." + host);
      var parts = host.split(".");
      if (parts.length > 2) {
        var parent = parts.slice(-2).join(".");
        domainVariants.push(parent);
        domainVariants.push("." + parent);
      }
    }

    rawCookies.forEach(function (pair) {
      var eqIndex = pair.indexOf("=");
      var name = (eqIndex >= 0 ? pair.slice(0, eqIndex) : pair).trim();
      if (!/^(_ga($|_)|_gid$|_gat($|_))/.test(name)) {
        return;
      }
      domainVariants.forEach(function (domain) {
        var domainAttr = domain ? "; domain=" + domain : "";
        document.cookie = name + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; max-age=0; path=/" + domainAttr;
      });
    });
  }

  function saveConsent(consent) {
    var payload = {
      essential: true,
      analytics: Boolean(consent && consent.analytics),
      marketing: Boolean(consent && consent.marketing),
      updatedAt: new Date().toISOString()
    };
    var serialized = JSON.stringify(payload);
    safeStorageSet(window.localStorage, storageKey, serialized);
    var secureFlag = window.location && window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie =
      cookieName +
      "=" +
      encodeURIComponent(serialized) +
      "; path=/; max-age=" +
      COOKIE_MAX_AGE +
      "; SameSite=Lax" +
      secureFlag;
    return payload;
  }

  function shouldSuppressNetwork() {
    return Boolean(config.suppressTestTraffic && isTestTraffic() && !isDebugMode());
  }

  function loadGtagIfNeeded() {
    if (!measurementId || gtagLoaded || shouldSuppressNetwork()) {
      return false;
    }

    window["ga-disable-" + measurementId] = false;
    var existing = document.querySelector
      ? document.querySelector('script[data-ga4-loader="' + measurementId + '"]')
      : null;

    if (!existing && document.head && typeof document.createElement === "function") {
      var script = document.createElement("script");
      script.async = true;
      script.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(measurementId);
      script.setAttribute("data-ga4-loader", measurementId);
      document.head.appendChild(script);
    }

    var cfg = { send_page_view: true };
    if (isDebugMode()) {
      cfg.debug_mode = true;
    }
    if (isTestTraffic()) {
      cfg.traffic_type = "internal";
      cfg.is_test_traffic = "true";
    }

    window.gtag("js", new Date());
    window.gtag("config", measurementId, cfg);
    gtagLoaded = true;
    window.__MSQ_GA4_GTAG_LOADED__ = true;
    return true;
  }

  function hasAnalyticsPermission() {
    if (consentMode === "advanced") {
      return true;
    }
    var consent = readConsent();
    return Boolean(consent && consent.analytics);
  }

  function isDedupeSeen(eventName, dedupeKey) {
    if (!dedupeKey) {
      return false;
    }
    var storage = eventName === "purchase" ? window.localStorage : window.sessionStorage;
    return safeStorageGet(storage, "msq_ga4_sent_" + dedupeKey) === "1";
  }

  function markDedupeSeen(eventName, dedupeKey) {
    if (!dedupeKey) {
      return;
    }
    var storage = eventName === "purchase" ? window.localStorage : window.sessionStorage;
    safeStorageSet(storage, "msq_ga4_sent_" + dedupeKey, "1");
  }

  function enrichParams(rawParams) {
    var params = cloneObj(rawParams || {});
    if (isDebugMode()) {
      params.debug_mode = true;
    }
    if (isTestTraffic()) {
      params.traffic_type = "internal";
      params.is_test_traffic = "true";
    }
    return params;
  }

  function pushEvent(eventName, rawParams, dedupeKey) {
    if (!eventName || typeof eventName !== "string") {
      return false;
    }
    if (isDedupeSeen(eventName, dedupeKey)) {
      return false;
    }

    if (!hasAnalyticsPermission()) {
      var alreadyQueued = pendingEvents.some(function (evt) {
        return dedupeKey && evt.dedupeKey === dedupeKey;
      });
      if (!alreadyQueued) {
        pendingEvents.push({
          name: eventName,
          params: cloneObj(rawParams || {}),
          dedupeKey: dedupeKey || null
        });
      }
      return false;
    }

    var params = enrichParams(rawParams);
    window.gtag("event", eventName, params);
    markDedupeSeen(eventName, dedupeKey);
    return true;
  }

  function flushPendingEvents() {
    if (!hasAnalyticsPermission() || pendingEvents.length === 0) {
      return;
    }
    var queue = pendingEvents.slice();
    pendingEvents = [];
    queue.forEach(function (evt) {
      pushEvent(evt.name, evt.params, evt.dedupeKey);
    });
  }

  function applyConsent(consentInput, options) {
    var payload = saveConsent(consentInput);
    var opts = options || {};

    window.gtag("consent", "update", {
      analytics_storage: payload.analytics ? "granted" : "denied",
      ad_storage: payload.marketing ? "granted" : "denied",
      ad_user_data: payload.marketing ? "granted" : "denied",
      ad_personalization: payload.marketing ? "granted" : "denied"
    });

    if (payload.analytics) {
      if (measurementId) {
        window["ga-disable-" + measurementId] = false;
      }
      loadGtagIfNeeded();
      flushPendingEvents();
    } else {
      if (measurementId) {
        window["ga-disable-" + measurementId] = true;
      }
      pendingEvents = [];
      deleteAnalyticsCookies();
    }

    if (typeof window.dispatchEvent === "function" && typeof window.CustomEvent === "function") {
      window.dispatchEvent(new window.CustomEvent("cookieConsentUpdated", { detail: payload }));
    }

    if (!opts.keepBanner) {
      var banner = document.getElementById("gdpr-cookie-banner");
      if (banner && typeof banner.remove === "function") {
        banner.remove();
      }
      showReopenButton();
    }

    return payload;
  }

  function revokeConsent() {
    return applyConsent({ analytics: false, marketing: false });
  }

  function showReopenButton() {
    if (!document.body || document.getElementById("gdpr-cookie-reopen")) {
      return;
    }
    var btn = document.createElement("button");
    btn.id = "gdpr-cookie-reopen";
    btn.type = "button";
    btn.textContent = "Cookies";
    btn.setAttribute("aria-label", "Zmień ustawienia plików cookies");
    btn.addEventListener("click", function () {
      if (typeof btn.remove === "function") {
        btn.remove();
      }
      renderBanner(readConsent());
    });
    document.body.appendChild(btn);
  }

  function renderBanner(existing) {
    if (!document.body || document.getElementById("gdpr-cookie-banner")) {
      return;
    }

    var analyticsChecked = existing ? Boolean(existing.analytics) : false;
    var marketingChecked = existing ? Boolean(existing.marketing) : false;
    var privacyUrl = escapeHtml(config.privacyPolicyUrl || "/pl/content/2-polityka-prywatnosci");

    var banner = document.createElement("div");
    banner.id = "gdpr-cookie-banner";
    banner.setAttribute("role", "dialog");
    banner.setAttribute("aria-modal", "false");
    banner.setAttribute("aria-label", "Informacja o plikach cookies i Google Consent Mode v2");

    banner.innerHTML =
      '<div class="gdpr-cookie-row">' +
      '  <div class="gdpr-cookie-copy">' +
      "    <h3>Dbamy o Twoją prywatność (pliki cookies)</h3>" +
      '    <p>Używamy niezbędnych cookies do działania sklepu oraz opcjonalnych cookies analitycznych (Google Analytics 4) i marketingowych. Do czasu zgody nie zapisujemy cookies analitycznych. <a href="' +
      privacyUrl +
      '">Polityka prywatności</a>.</p>' +
      "  </div>" +
      '  <div class="gdpr-cookie-actions">' +
      '    <button type="button" class="gdpr-btn" id="gdpr-btn-settings" aria-expanded="false" aria-controls="gdpr-cookie-options">Ustawienia</button>' +
      '    <button type="button" class="gdpr-btn gdpr-btn-save" id="gdpr-btn-save">Zapisz wybór</button>' +
      '    <button type="button" class="gdpr-btn" id="gdpr-btn-essential">Tylko niezbędne</button>' +
      '    <button type="button" class="gdpr-btn gdpr-btn-primary" id="gdpr-btn-accept">Akceptuj wszystkie</button>' +
      "  </div>" +
      "</div>" +
      '<div class="gdpr-cookie-options" id="gdpr-cookie-options">' +
      '  <label class="gdpr-cookie-opt"><input type="checkbox" checked disabled /><span><strong>Niezbędne</strong><small>Sesja, koszyk, logowanie i bezpieczeństwo (zawsze aktywne).</small></span></label>' +
      '  <label class="gdpr-cookie-opt"><input type="checkbox" id="gdpr-opt-analytics"' +
      (analyticsChecked ? " checked" : "") +
      " /><span><strong>Analityczne (analytics_storage)</strong><small>Pomiar odwiedzin i konwersji w Google Analytics 4.</small></span></label>" +
      '  <label class="gdpr-cookie-opt"><input type="checkbox" id="gdpr-opt-marketing"' +
      (marketingChecked ? " checked" : "") +
      " /><span><strong>Marketingowe (ad_storage, ad_user_data, ad_personalization)</strong><small>Dopasowanie ofert i pomiar skuteczności kampanii.</small></span></label>" +
      "</div>";

    document.body.appendChild(banner);

    var optionsEl = document.getElementById("gdpr-cookie-options");
    var settingsBtn = document.getElementById("gdpr-btn-settings");
    var essentialBtn = document.getElementById("gdpr-btn-essential");
    var acceptBtn = document.getElementById("gdpr-btn-accept");
    var saveBtn = document.getElementById("gdpr-btn-save");

    if (settingsBtn && optionsEl) {
      settingsBtn.addEventListener("click", function () {
        var open = optionsEl.classList.toggle("is-open");
        banner.classList.toggle("has-options-open", open);
        settingsBtn.setAttribute("aria-expanded", open ? "true" : "false");
      });
    }

    if (essentialBtn) {
      essentialBtn.addEventListener("click", function () {
        applyConsent({ analytics: false, marketing: false });
      });
    }

    if (acceptBtn) {
      acceptBtn.addEventListener("click", function () {
        applyConsent({ analytics: true, marketing: true });
      });
    }

    if (saveBtn) {
      saveBtn.addEventListener("click", function () {
        var optA = document.getElementById("gdpr-opt-analytics");
        var optM = document.getElementById("gdpr-opt-marketing");
        applyConsent({
          analytics: Boolean(optA && optA.checked),
          marketing: Boolean(optM && optM.checked)
        });
      });
    }
  }

  function openBanner() {
    var reopen = document.getElementById("gdpr-cookie-reopen");
    if (reopen && typeof reopen.remove === "function") {
      reopen.remove();
    }
    renderBanner(readConsent());
  }

  function normalizeCartProduct(raw) {
    var idProduct = Number(raw.id_product || 0);
    var idAttr = Number(raw.id_product_attribute || 0);
    if (!idProduct) {
      return null;
    }

    var qty = Math.max(1, Number(raw.cart_quantity || raw.quantity || 1));
    var price = round2(
      raw.price_wt !== undefined
        ? raw.price_wt
        : raw.price_amount !== undefined
          ? raw.price_amount
          : raw.price || 0
    );
    var regularPrice = round2(
      raw.price_without_reduction !== undefined
        ? raw.price_without_reduction
        : raw.regular_price_amount !== undefined
          ? raw.regular_price_amount
          : price
    );
    if (regularPrice < price) {
      regularPrice = price;
    }
    var discountUnit = round2(Math.max(0, regularPrice - price));
    var hasDiscount = Boolean(raw.has_discount) || discountUnit >= 0.01;
    var discountPercent =
      hasDiscount && regularPrice > 0 ? Math.round((discountUnit / regularPrice) * 1000) / 10 : 0;

    var variant = "";
    if (typeof raw.attributes_small === "string" && raw.attributes_small.trim()) {
      variant = raw.attributes_small.trim();
    } else if (raw.attributes && typeof raw.attributes === "object") {
      variant = Object.keys(raw.attributes)
        .map(function (k) {
          return String(raw.attributes[k] || "").trim();
        })
        .filter(Boolean)
        .join(" - ");
    }

    var item = {
      item_id: String(idProduct),
      item_name: String(raw.name || "Produkt").trim(),
      item_brand: String(raw.manufacturer_name || "Mosquito").trim() || "Mosquito",
      price: price,
      quantity: qty
    };
    if (raw.category_name || raw.category) {
      item.item_category = String(raw.category_name || raw.category).trim();
    }
    if (variant) {
      item.item_variant = variant;
    }
    if (hasDiscount && discountUnit >= 0.01) {
      item.discount = discountUnit;
    }

    return {
      key: idProduct + ":" + idAttr,
      quantity: qty,
      id_product: idProduct,
      id_product_attribute: idAttr,
      has_discount: hasDiscount,
      regular_price: regularPrice,
      discount_unit: discountUnit,
      discount_percent: discountPercent,
      item: item
    };
  }

  function emitItemCartDelta(eventName, entry, deltaQty) {
    var qty = Math.max(1, Number(deltaQty || 1));
    var item = cloneObj(entry.item);
    item.quantity = qty;

    var value = round2(Number(item.price || 0) * qty);
    var currency = config.currency || "PLN";

    pushEvent(eventName, {
      currency: currency,
      value: value,
      items: [item]
    });

    // Zdarzenie własne D5: dodanie do koszyka produktu objętego promocją cenową
    if (eventName === "add_to_cart") {
      var regularPrice = Number(entry.regular_price || item.price || 0);
      var itemPrice = Number(item.price || 0);
      var unitDiscount = round2(
        Number(
          entry.discount_unit !== undefined
            ? entry.discount_unit
            : item.discount !== undefined
              ? item.discount
              : Math.max(0, regularPrice - itemPrice)
        )
      );
      var isPromo =
        Boolean(entry.has_discount) || unitDiscount >= 0.01 || regularPrice - itemPrice >= 0.01;

      if (isPromo) {
        var discountAmount = round2(unitDiscount * qty);
        var discountPercent =
          entry.discount_percent && Number(entry.discount_percent) > 0
            ? Number(entry.discount_percent)
            : regularPrice > 0
              ? Math.round((unitDiscount / regularPrice) * 1000) / 10
              : 0;
        var promotionSource =
          config.controller === "pricesdrop"
            ? "prices_drop"
            : config.controller === "product"
              ? "product_page"
              : config.controller || "catalog";

        pushEvent("add_promo_to_cart", {
          currency: currency,
          value: value,
          discount_amount: discountAmount,
          discount_percent: discountPercent,
          item_id: item.item_id,
          item_name: item.item_name,
          item_category: item.item_category || "",
          item_variant: item.item_variant || "",
          quantity: qty,
          promotion_source: promotionSource,
          items: [item]
        });
      }
    }
  }

  function handleUpdateCart(event) {
    var respProducts =
      event && event.resp && event.resp.cart && Array.isArray(event.resp.cart.products)
        ? event.resp.cart.products
        : null;

    if (respProducts !== null) {
      var nextSnapshot = {};
      respProducts.forEach(function (raw) {
        var norm = normalizeCartProduct(raw);
        if (norm) {
          nextSnapshot[norm.key] = norm;
        }
      });

      Object.keys(nextSnapshot).forEach(function (key) {
        var nextEntry = nextSnapshot[key];
        var prevQty = cartSnapshot[key] ? Number(cartSnapshot[key].quantity || 0) : 0;
        var diff = nextEntry.quantity - prevQty;
        if (diff > 0) {
          emitItemCartDelta("add_to_cart", nextEntry, diff);
        } else if (diff < 0) {
          emitItemCartDelta("remove_from_cart", nextEntry, Math.abs(diff));
        }
      });

      Object.keys(cartSnapshot).forEach(function (key) {
        if (!nextSnapshot[key]) {
          var prevEntry = cartSnapshot[key];
          emitItemCartDelta("remove_from_cart", prevEntry, Number(prevEntry.quantity || 1));
        }
      });

      cartSnapshot = nextSnapshot;
      return;
    }

    var reason = (event && event.reason) || {};
    var linkAction = String(reason.linkAction || "");
    if (linkAction === "add-to-cart" && currentProduct && currentProduct.item) {
      var qtyEl = document.getElementById("quantity_wanted");
      var addedQty = qtyEl ? Math.max(1, Number(qtyEl.value || 1)) : 1;
      emitItemCartDelta("add_to_cart", currentProduct, addedQty);
    } else if (linkAction === "delete-from-cart") {
      var delId = Number(reason.idProduct || reason.id_product || 0);
      var delAttr = Number(reason.idProductAttribute || reason.id_product_attribute || 0);
      var delKey = delId + ":" + delAttr;
      if (cartSnapshot[delKey]) {
        emitItemCartDelta("remove_from_cart", cartSnapshot[delKey], Number(cartSnapshot[delKey].quantity || 1));
        delete cartSnapshot[delKey];
      }
    }
  }

  function handleUpdatedProduct() {
    var detailsEl = document.getElementById("product-details");
    if (!detailsEl || !detailsEl.getAttribute) {
      return;
    }
    var raw = detailsEl.getAttribute("data-product");
    if (!raw) {
      return;
    }
    try {
      var parsed = JSON.parse(raw);
      var attrId = String(parsed.id_product_attribute || 0);
      if (currentProduct && currentProduct.combinations && currentProduct.combinations[attrId]) {
        var comb = cloneObj(currentProduct.combinations[attrId]);
        comb.combinations = currentProduct.combinations;
        currentProduct = comb;
        return;
      }
      var normalized = normalizeCartProduct(parsed);
      if (normalized) {
        if (currentProduct && currentProduct.combinations) {
          normalized.combinations = currentProduct.combinations;
        }
        currentProduct = normalized;
      }
    } catch (_err) {
      // Ignoruj niepoprawny JSON w data-product.
    }
  }

  function processPageEvents() {
    if (pageEventsProcessed) {
      return;
    }
    pageEventsProcessed = true;
    var list = Array.isArray(config.pageEvents) ? config.pageEvents : [];
    list.forEach(function (evt) {
      if (evt && evt.name) {
        pushEvent(evt.name, evt.params || {}, evt.dedupeKey || null);
      }
    });
  }

  function findBannerLink(node) {
    var cur = node;
    while (cur && cur !== document) {
      if (cur.tagName === "A") {
        var hasAttr = typeof cur.getAttribute === "function" && cur.getAttribute("data-ga4-banner");
        var cls = typeof cur.className === "string" ? cur.className : "";
        var isBannerClass =
          (cur.classList &&
            (cur.classList.contains("msq-promo-banner") || cur.classList.contains("msq-hero-link"))) ||
          cls.indexOf("msq-promo-banner") >= 0 ||
          cls.indexOf("msq-hero-link") >= 0;
        if (hasAttr || isBannerClass) {
          return cur;
        }
      }
      cur = cur.parentNode;
    }
    return null;
  }

  function handleBannerClick(event) {
    if (!event || !event.target) {
      return;
    }
    var link = findBannerLink(event.target);
    if (!link) {
      return;
    }

    var isPromo =
      (link.classList && link.classList.contains("msq-promo-banner")) ||
      (typeof link.className === "string" && link.className.indexOf("msq-promo-banner") >= 0);
    var bannerId =
      (link.getAttribute && link.getAttribute("data-ga4-banner")) ||
      (isPromo ? "home_promo_banner" : "home_hero_banner");
    var bannerName =
      (link.getAttribute && link.getAttribute("data-ga4-banner-name")) ||
      (link.getAttribute && link.getAttribute("title")) ||
      String(link.textContent || "").trim() ||
      bannerId;
    var bannerSlot =
      (link.getAttribute && link.getAttribute("data-ga4-banner-slot")) ||
      (isPromo ? "home_promo_banner" : "home_hero_slider");
    var targetUrl = (link.getAttribute && link.getAttribute("href")) || link.href || "";

    pushEvent("promo_banner_click", {
      banner_id: bannerId,
      banner_name: bannerName,
      banner_slot: bannerSlot,
      target_url: targetUrl,
      page_location: (window.location && window.location.href) || "",
      transport_type: "beacon"
    });
  }

  function bindBannerClicks() {
    if (document && typeof document.addEventListener === "function") {
      document.addEventListener("click", handleBannerClick, true);
    }
  }

  function bindPrestashopEvents() {
    if (typeof window.prestashop === "undefined" || typeof window.prestashop.on !== "function") {
      return;
    }
    window.prestashop.on("updateCart", handleUpdateCart);
    window.prestashop.on("updatedProduct", handleUpdatedProduct);
  }

  function init() {
    var existing = readConsent();
    if (existing && existing.essential) {
      showReopenButton();
      if (!existing.analytics && measurementId) {
        window["ga-disable-" + measurementId] = true;
      }
    } else {
      renderBanner(null);
    }

    processPageEvents();
    bindPrestashopEvents();
    bindBannerClicks();
  }

  window.__MSQ_GA4_TRACKER__ = {
    version: TRACKER_VERSION,
    getConfig: function () {
      return cloneObj(config);
    },
    getConsent: readConsent,
    applyConsent: applyConsent,
    revokeConsent: revokeConsent,
    openBanner: openBanner,
    isDebugMode: isDebugMode,
    isTestTraffic: isTestTraffic,
    pushEvent: pushEvent,
    getCartSnapshot: function () {
      return cloneMap(cartSnapshot);
    },
    getCurrentProduct: function () {
      return currentProduct ? cloneObj(currentProduct) : null;
    },
    getPendingEvents: function () {
      return cloneObj(pendingEvents);
    },
    deleteAnalyticsCookies: deleteAnalyticsCookies
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
