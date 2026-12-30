# Instrukcja konfiguracji i odbioru Google Analytics 4 (Etap 2 – W3 + D5)

Dokument opisuje wdrożenie modułu `shop/modules/ps_ga4analytics/`, konfigurację usługi Google Analytics 4 (GA4), zgodność z Consent Mode v2, filtrowanie ruchu testowego E2E (W4) oraz przygotowanie danych do odbioru.

> **Bezpieczeństwo:** Nie commituj `GA4_MEASUREMENT_ID`, danych konta Google ani zrzutów zawierających wrażliwe dane dostępowe do repozytorium.

---

## 1. Utworzenie usługi i strumienia danych w GA4

1. Zaloguj się do Google Analytics i utwórz nową **właściwość (Property) GA4** dla sklepu:
   - Strefa czasowa raportowania: **Polska (GMT+01:00 / CET)**
   - Waluta: **Polski złoty (PLN)**
2. Utwórz **strumień danych (Data Stream)** typu **Sieć (Web)**:
   - Adres URL sklepu na klastrze Docker Swarm (np. `https://<adres-klastra>:<port>`)
   - Włącz **Pomiar zaawansowany (Enhanced Measurement)**
   - Skopiuj **Identyfikator pomiaru** w formacie `G-XXXXXXXXXX`.
3. Nadaj prowadzącemu dostęp:
   - **Administracja → Zarządzanie dostępem do usługi → Dodaj użytkowników**
   - Rola: co najmniej **Czytelnik (Viewer)**.

---

## 2. Przekazanie `GA4_MEASUREMENT_ID` w środowisku Swarm / lokalnym

Moduł `ps_ga4analytics` odczytuje identyfikator kaskadowo (pierwsza niepusta wartość wygrywa):

1. Plik wskazany przez `GA4_MEASUREMENT_ID_FILE` (Docker secret)
2. Domyślny sekret Swarm `/run/secrets/ga4_measurement_id`
3. Zmienna środowiskowa `GA4_MEASUREMENT_ID` (w `.env` lub przy `docker stack deploy`)
4. Pole w panelu administracyjnym PrestaShop (**Moduły → Menedżer modułów → Google Analytics 4 + Consent Mode v2 → Konfiguruj**).

Przykład dla środowiska lokalnego (`.env` — nie commitować!):

```env
GA4_MEASUREMENT_ID=G-XXXXXXXXXX
GA4_CONSENT_MODE=basic
GA4_DEBUG_MODE=0
```

> **Uwaga:** Jeśli `GA4_MEASUREMENT_ID` jest puste, baner Consent Mode v2 oraz `window.dataLayer` nadal działają poprawnie — pomijane jest wyłącznie ładowanie zewnętrznego skryptu `googletagmanager.com/gtag/js`.

Przy starcie kontenera skrypt `shop/docker-entrypoint.sh` automatycznie instaluje/aktualizuje `ps_ga4analytics` oraz **wyłącza konfliktujący natywny moduł `ps_googleanalytics` v5.0.2** (który posiadał wpisy `"send_to": false` w `ps_ganalytics_data`).

---

## 3. Zdarzenia e-commerce GA4 (W3)

Moduł wysyła zdarzenia zgodne ze schematem **GA4 Ecommerce** (`items[]`, `currency`, `value`):

| Zdarzenie | Moment emisji | Główne parametry |
| :--- | :--- | :--- |
| `view_item` | Otwarcie karty produktu | `currency`, `value`, `items` (`item_id`, `item_name`, `item_brand`, `item_category`, `item_variant`, `price`, `discount`, `quantity`) |
| `view_cart` | Otwarcie strony koszyka | `currency`, `value`, `items` |
| `add_to_cart` | Dodanie produktu lub zwiększenie ilości (delta z `updateCart`) | `currency`, `value`, `items` |
| `remove_from_cart` | Usunięcie lub zmniejszenie ilości w koszyku | `currency`, `value`, `items` |
| `begin_checkout` | Wejście do kasy (`order`), deduplikowane w `sessionStorage` | `currency`, `value`, `coupon` (opcjonalnie), `items` |
| `purchase` | Strona potwierdzenia zamówienia (`order-confirmation`), deduplikowane po `transaction_id` w `localStorage` | `transaction_id`, `value`, `tax`, `shipping`, `currency`, `coupon` (opcjonalnie), `items` |

`item_id` ma zawsze postać identyfikatora produktu (`(string) id_product`), dzięki czemu lejek GA4 poprawnie łączy zdarzenia niezależnie od wybranego rozmiaru (`item_variant`).

---

## 4. Zgoda na cookies – Google Consent Mode v2

- W `<head>` (przed jakimikolwiek tagami) zawsze wykonywane jest:
  ```js
  gtag('consent', 'default', {
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    analytics_storage: 'denied',
    functionality_storage: 'granted',
    security_storage: 'granted',
    wait_for_update: 500
  });
  ```
- Domyślny tryb **`basic`**:
  - Przed wyborem użytkownika **nie są zapisywane żadne pliki cookies** (`_ga`, `_ga_*`, `_gid`, `_gat`, ani cookie zgody) i nie jest pobierany `gtag.js`.
  - Zdarzenia strony wejściowej (np. `view_item`, `purchase`) trafiają do kolejki `pendingEvents` i zostają wysłane od razu po kliknięciu „Akceptuj wszystkie” lub zapisaniu zgody analitycznej.
  - Wycofanie zgody przyciskiem **Cookies** (lewy dolny róg) wysyła `consent update` z `'denied'`, ustawia `window['ga-disable-<ID>'] = true` i usuwa istniejące cookies `_ga*`.
- Opcjonalny tryb **`advanced`** (`GA4_CONSENT_MODE=advanced`): ładuje `gtag.js` w trybie pingów cookieless z domyślnym `'denied'`.

---

## 5. Weryfikacja w DebugView i DevTools

1. Otwórz sklep z parametrem `?ga_debug=1` (zapamiętywane w `sessionStorage` dla całej sesji; wyłączenie przez `?ga_debug=0`).
2. W panelu GA4 otwórz **Administracja → Wyświetlanie danych → DebugView**.
3. Przejdź ścieżkę: strona główna → karta produktu (`view_item`) → dodaj do koszyka (`add_to_cart`) → kasa (`begin_checkout`) → zamówienie (`purchase`).
4. W DevTools → **Application → Cookies** sprawdź, że przed kliknięciem zgody w banerze **nie istnieją** cookies `_ga` ani `_ga_*`.

---

## 6. Wykluczanie ruchu testowego E2E (W4)

- Testy E2E (`tests/e2e/ga4.spec.ts`) przechwytują i blokują żądania do `googletagmanager.com` oraz `google-analytics.com` przez `page.route`.
- Klienci zakładani przez testy `registration.spec.ts` / `cart.spec.ts` (np. `e2e.*@example.com`) pasują do wzorca `PS_GA4_TEST_EMAIL_REGEX`, dlatego wszystkie ich zdarzenia otrzymują `traffic_type: "internal"` oraz `is_test_traffic: "true"`.
- W panelu GA4 skonfiguruj filtr ruchu wewnętrznego:
  1. **Strumień danych → Skonfiguruj ustawienia tagu → Zdefiniuj ruch wewnętrzny** (parametr `traffic_type` równy `internal`).
  2. **Administracja → Zbieranie i modyfikowanie danych → Filtry danych → Ruch wewnętrzny** (stan: **Aktywny**).
- Dodatkowo możesz włączyć `GA4_SUPPRESS_TEST_TRAFFIC=1`, aby całkowicie blokować wysyłkę sieciową z kont testowych poza trybem `?ga_debug=1`.

---

## 7. Harmonogram zbierania danych przed odbiorem

Raporty standardowe GA4 mają opóźnienie do **24–48 godzin**. Zaplanuj:
1. Wdrożenie sklepu z poprawnym `GA4_MEASUREMENT_ID` co najmniej **5–7 dni przed odbiorem**.
2. Wygenerowanie **co najmniej 50 sesji** (raport *Pozyskiwanie*) oraz **co najmniej 20 rzeczywistych/próbnych zamówień `purchase` z wartością** (raport *Monetyzacja*) z prawdziwymi danymi (niezapisanymi jako `e2e.*@example.com`).
3. Weryfikację obecności danych w standardowych raportach GA4 na **≥ 48 godzin przed odbiorem** (widok czasu rzeczywistego nie wystarcza).

---

## 8. Kluczowe zdarzenia i lejek Eksploracji GA4 (D5)

Moduł `ps_ga4analytics` (`v1.1.0`) emituje następujące zdarzenia pod wymaganie **D5**:

| Zdarzenie | Moment emisji | Parametry |
| :--- | :--- | :--- |
| `sign_up` | Zakończona rejestracja klienta (przeniesione przez zaszyfrowane ciasteczko przez HTTP 302 — działa bezstanowo na wielu replikach Swarm) | `method` (`registration_form` lub `checkout`) |
| `add_promo_to_cart` | Dodanie do koszyka produktu objętego aktywną promocją cenową (30 promocji D3 Omnibus) | `currency`, `value`, `discount_amount`, `discount_percent`, `item_id`, `item_name`, `item_category`, `item_variant`, `quantity`, `promotion_source`, `items` |
| `promo_banner_click` | Kliknięcie baneru promocyjnego lub slajdu hero (`data-ga4-banner`) | `banner_id`, `banner_name`, `banner_slot`, `target_url`, `page_location`, `transport_type: 'beacon'` |

### Konfiguracja kluczowych zdarzeń (Key Events) w panelu GA4
1. Najpierw wywołaj każde zdarzenie co najmniej raz na sklepie z `?ga_debug=1` (lub przez normalną wizytę), aby pojawiło się w GA4.
2. Przejdź do **Administracja → Wyświetlanie danych → Zdarzenia** (lub **Kluczowe zdarzenia → Nowe kluczowe zdarzenie**).
3. Dodaj i oznacz jako **Kluczowe zdarzenie**:
   - `sign_up` (zakończona rejestracja),
   - `add_promo_to_cart` (dodanie do koszyka produktu w promocji),
   - opcjonalnie `promo_banner_click` (kliknięcie baneru promocyjnego).

### Konfiguracja lejka w Eksploracjach GA4 (Funnel Exploration)
1. Przejdź do **Eksplorowanie → Puste** i wybierz technikę **Eksploracja ścieżki (Funnel exploration)**.
2. Nazwij raport: `Lejek zakupowy Mosquito`.
3. Skonfiguruj 4 kroki (jako zamknięty lub otwarty lejek):
   1. **Wyświetlenie produktu:** zdarzenie `view_item`
   2. **Dodanie do koszyka:** zdarzenie `add_to_cart`
   3. **Rozpoczęcie zamówienia:** zdarzenie `begin_checkout`
   4. **Zakup:** zdarzenie `purchase`
4. Zapisz eksplorację i opcjonalnie dodaj wymiar podziału (np. *Kategoria urządzenia*).

### Jak pokazać historię osiągnięcia obu kluczowych zdarzeń na odbiorze?
- Otwórz **Raporty → Zaangażowanie → Zdarzenia** (lub **Kluczowe zdarzenia**) i wybierz zakres dat obejmujący min. 48 h przed odbiorem.
- Pokaż wiersze `sign_up` oraz `add_promo_to_cart` (i opcjonalnie `promo_banner_click`) wraz z liczbą zdarzeń > 0 oraz wykresem czasowym.

---

## 9. Ściągawka na modyfikację na żywo podczas obrony

> Zadanie przykładowe: **„Dodaj nowy parametr do własnego zdarzenia GA4 i pokaż go w DebugView.”**

1. Edytuj `shop/modules/ps_ga4analytics/views/js/ga4-tracker.js` w miejscu wywołania `pushEvent("promo_banner_click", ...)` lub `pushEvent("add_promo_to_cart", ...)` — dopisz np. `campaign_stage: "etap2"` albo `banner_position: "above_fold"`.
2. Zaktualizuj plik na klastrze (nowy build obrazu przez CI/CD i `deploy/deploy.sh` albo szybki reload w trybie testowym) i wyczyść cache przeglądarki (`Ctrl+F5`, aby załadowała nową wersję `ga4-tracker.js`).
3. Otwórz sklep z `?ga_debug=1` i wywołaj akcję (kliknij baner / dodaj produkt promocyjny).
4. W **GA4 → Administracja → Wyświetlanie danych → DebugView** kliknij zdarzenie i rozwiń listę parametrów — nowy parametr pojawi się na żywo.
