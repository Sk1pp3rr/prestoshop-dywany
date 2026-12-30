<?php
/**
 * Moduł PrestaShop 8.2: Integracja Google Analytics 4 i Consent Mode v2 (Etap 2 – W3).
 *
 * Zapewnia:
 * - inicjalizację Google Consent Mode v2 (domyślnie 'denied' przed załadowaniem tagów),
 * - baner zgody na pliki cookies (tryb Basic bez cookies przed zgodą oraz opcjonalny Advanced),
 * - obsługę Measurement ID z Docker secrets (/run/secrets/ga4_measurement_id lub GA4_MEASUREMENT_ID_FILE),
 *   zmiennych środowiskowych (GA4_MEASUREMENT_ID) albo panelu administracyjnego,
 * - standardowe zdarzenia e-commerce GA4 (view_item, view_cart, add_to_cart, remove_from_cart,
 *   begin_checkout, purchase) ze spójnym item_id, currency, value i tablicą items,
 * - oznaczanie i opcjonalne tłumienie ruchu testowego E2E (traffic_type: 'internal'),
 * - łatwe włączenie DebugView parametrem ?ga_debug=1.
 */
if (!defined('_PS_VERSION_')) {
    exit;
}

class Ps_Ga4analytics extends Module
{
    public const CFG_MEASUREMENT_ID = 'PS_GA4_MEASUREMENT_ID';
    public const CFG_CONSENT_MODE = 'PS_GA4_CONSENT_MODE';
    public const CFG_DEBUG_MODE = 'PS_GA4_DEBUG_MODE';
    public const CFG_TEST_EMAIL_REGEX = 'PS_GA4_TEST_EMAIL_REGEX';
    public const CFG_SUPPRESS_TEST_TRAFFIC = 'PS_GA4_SUPPRESS_TEST_TRAFFIC';

    public const DEFAULT_CONSENT_MODE = 'basic';
    public const DEFAULT_TEST_EMAIL_REGEX = '(^e2e\\.|@example\\.com$|@mosquito\\.local$|\\.test$)';
    public const DEFAULT_SECRET_PATH = '/run/secrets/ga4_measurement_id';

    /** @var bool Zapobiega podwójnej emisji zdarzenia purchase w ramach jednego żądania */
    private bool $purchaseEmittedInHeader = false;

    public function __construct()
    {
        $this->name = 'ps_ga4analytics';
        $this->tab = 'analytics_stats';
        $this->version = '1.1.0';
        $this->author = 'prestoshop-dywany team';
        $this->need_instance = 0;
        $this->bootstrap = true;
        $this->ps_versions_compliancy = [
            'min' => '8.0.0',
            'max' => _PS_VERSION_,
        ];

        parent::__construct();

        $this->displayName = $this->l('Google Analytics 4 + Consent Mode v2');
        $this->description = $this->l(
            'Integracja sklepu z Google Analytics 4 (zdarzenia e-commerce, DebugView, wykluczanie ruchu testowego E2E) oraz baner zgody Consent Mode v2.'
        );
    }

    /**
     * Lista wymaganych hooków modułu.
     *
     * @return string[]
     */
    public function getRequiredHooks(): array
    {
        return [
            'displayHeader',
            'displayOrderConfirmation',
            'actionCustomerAccountAdd',
        ];
    }

    public function install(): bool
    {
        if (!parent::install()) {
            return false;
        }

        $this->initDefaultConfig();

        foreach ($this->getRequiredHooks() as $hookName) {
            if (!$this->registerHook($hookName)) {
                return false;
            }
        }

        $this->disableConflictingNativeModule();

        return true;
    }

    public function uninstall(): bool
    {
        Configuration::deleteByName(self::CFG_MEASUREMENT_ID);
        Configuration::deleteByName(self::CFG_CONSENT_MODE);
        Configuration::deleteByName(self::CFG_DEBUG_MODE);
        Configuration::deleteByName(self::CFG_TEST_EMAIL_REGEX);
        Configuration::deleteByName(self::CFG_SUPPRESS_TEST_TRAFFIC);

        return parent::uninstall();
    }

    /**
     * Idempotentna synchronizacja stanu modułu (aktywność, wersja, hooki, domyślne ustawienia,
     * deaktywacja konfliktującego ps_googleanalytics). Zwraca true, jeśli wykonano zmianę w DB.
     */
    public function ensureSetup(): bool
    {
        $changed = false;
        $db = Db::getInstance();

        $row = $db->getRow(
            'SELECT `id_module`, `active`, `version` FROM `' . _DB_PREFIX_ . "module` WHERE `name` = '" . pSQL($this->name) . "'"
        );
        if (!$row) {
            return false;
        }

        $idModule = (int) $row['id_module'];
        $this->id = $idModule;

        if ((int) $row['active'] !== 1) {
            $db->execute(
                'UPDATE `' . _DB_PREFIX_ . 'module` SET `active` = 1 WHERE `id_module` = ' . $idModule
            );
            $changed = true;
        }

        if (version_compare((string) $row['version'], $this->version, '<')) {
            $db->execute(
                'UPDATE `' . _DB_PREFIX_ . "module` SET `version` = '" . pSQL($this->version) . "' WHERE `id_module` = " . $idModule
            );
            $changed = true;
        }

        $idShop = (int) ($this->context->shop->id ?? 1) ?: 1;
        $shopRow = (int) $db->getValue(
            'SELECT COUNT(*) FROM `' . _DB_PREFIX_ . 'module_shop` WHERE `id_module` = ' . $idModule . ' AND `id_shop` = ' . $idShop
        );
        if ($shopRow === 0) {
            $db->execute(
                'INSERT IGNORE INTO `' . _DB_PREFIX_ . 'module_shop` (`id_module`, `id_shop`, `enable_device`) VALUES (' . $idModule . ', ' . $idShop . ', 7)'
            );
            $changed = true;
        }

        if ($this->initDefaultConfig()) {
            $changed = true;
        }

        foreach ($this->getRequiredHooks() as $hookName) {
            if (!$this->isRegisteredInHook($hookName)) {
                $this->registerHook($hookName);
                $changed = true;
            }
        }

        if ($this->disableConflictingNativeModule()) {
            $changed = true;
        }

        return $changed;
    }

    /**
     * Wyłącza natywny moduł ps_googleanalytics (v5.0.2 z błędami "send_to": false) i czyści jego kolejkę.
     */
    public function disableConflictingNativeModule(): bool
    {
        $changed = false;
        $db = Db::getInstance();

        $nativeActive = $db->getValue(
            'SELECT `active` FROM `' . _DB_PREFIX_ . "module` WHERE `name` = 'ps_googleanalytics'"
        );
        if ($nativeActive !== false && (int) $nativeActive === 1) {
            $db->execute(
                'UPDATE `' . _DB_PREFIX_ . "module` SET `active` = 0 WHERE `name` = 'ps_googleanalytics'"
            );
            $changed = true;
        }

        $queueTable = _DB_PREFIX_ . 'ganalytics_data';
        $hasQueueTable = (int) $db->getValue(
            "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = '" . pSQL($queueTable) . "'"
        );
        if ($hasQueueTable > 0) {
            $rowCount = (int) $db->getValue('SELECT COUNT(*) FROM `' . $queueTable . '`');
            if ($rowCount > 0) {
                $db->execute('TRUNCATE TABLE `' . $queueTable . '`');
                $changed = true;
            }
        }

        return $changed;
    }

    private function initDefaultConfig(): bool
    {
        $changed = false;
        $defaults = [
            self::CFG_MEASUREMENT_ID => '',
            self::CFG_CONSENT_MODE => self::DEFAULT_CONSENT_MODE,
            self::CFG_DEBUG_MODE => '0',
            self::CFG_TEST_EMAIL_REGEX => self::DEFAULT_TEST_EMAIL_REGEX,
            self::CFG_SUPPRESS_TEST_TRAFFIC => '0',
        ];

        foreach ($defaults as $key => $val) {
            if (!Configuration::hasKey($key)) {
                Configuration::updateValue($key, $val);
                $changed = true;
            }
        }

        return $changed;
    }

    /**
     * Kaskadowy odczyt Measurement ID:
     * 1) plik z GA4_MEASUREMENT_ID_FILE, 2) /run/secrets/ga4_measurement_id,
     * 3) zmienna GA4_MEASUREMENT_ID, 4) tabela ps_configuration.
     *
     * @return array{id: string, source: string, invalid: bool, raw: string}
     */
    public function resolveMeasurementIdInfo(): array
    {
        $candidates = [];

        $secretFileEnv = getenv('GA4_MEASUREMENT_ID_FILE');
        if (is_string($secretFileEnv) && trim($secretFileEnv) !== '') {
            $path = trim($secretFileEnv);
            if (is_file($path) && is_readable($path)) {
                $content = trim((string) @file_get_contents($path));
                if ($content !== '') {
                    $candidates[] = ['raw' => $content, 'source' => 'Docker secret (GA4_MEASUREMENT_ID_FILE)'];
                }
            }
        }

        if (is_file(self::DEFAULT_SECRET_PATH) && is_readable(self::DEFAULT_SECRET_PATH)) {
            $content = trim((string) @file_get_contents(self::DEFAULT_SECRET_PATH));
            if ($content !== '') {
                $candidates[] = ['raw' => $content, 'source' => 'Docker secret (/run/secrets/ga4_measurement_id)'];
            }
        }

        $envId = getenv('GA4_MEASUREMENT_ID');
        if (is_string($envId) && trim($envId) !== '') {
            $candidates[] = ['raw' => trim($envId), 'source' => 'Zmienna środowiskowa (GA4_MEASUREMENT_ID)'];
        }

        $dbId = trim((string) Configuration::get(self::CFG_MEASUREMENT_ID));
        if ($dbId !== '') {
            $candidates[] = ['raw' => $dbId, 'source' => 'Baza danych (Panel administracyjny)'];
        }

        if (empty($candidates)) {
            return ['id' => '', 'source' => 'Brak (nie skonfigurowano)', 'invalid' => false, 'raw' => ''];
        }

        $chosen = $candidates[0];
        if (preg_match('/^G-[A-Z0-9]{4,20}$/i', $chosen['raw'])) {
            return [
                'id' => strtoupper($chosen['raw']),
                'source' => $chosen['source'],
                'invalid' => false,
                'raw' => $chosen['raw'],
            ];
        }

        return [
            'id' => '',
            'source' => $chosen['source'],
            'invalid' => true,
            'raw' => $chosen['raw'],
        ];
    }

    public function resolveMeasurementId(): string
    {
        return $this->resolveMeasurementIdInfo()['id'];
    }

    public function resolveConsentMode(): string
    {
        $env = getenv('GA4_CONSENT_MODE');
        $raw = (is_string($env) && trim($env) !== '')
            ? strtolower(trim($env))
            : strtolower(trim((string) Configuration::get(self::CFG_CONSENT_MODE)));

        return in_array($raw, ['basic', 'advanced'], true) ? $raw : self::DEFAULT_CONSENT_MODE;
    }

    public function resolveDebugMode(): bool
    {
        $env = getenv('GA4_DEBUG_MODE');
        if (is_string($env) && trim($env) !== '') {
            return in_array(strtolower(trim($env)), ['1', 'true', 'yes', 'on'], true);
        }

        return (bool) Configuration::get(self::CFG_DEBUG_MODE);
    }

    public function resolveSuppressTestTraffic(): bool
    {
        $env = getenv('GA4_SUPPRESS_TEST_TRAFFIC');
        if (is_string($env) && trim($env) !== '') {
            return in_array(strtolower(trim($env)), ['1', 'true', 'yes', 'on'], true);
        }

        return (bool) Configuration::get(self::CFG_SUPPRESS_TEST_TRAFFIC);
    }

    public function resolveTestEmailRegex(): string
    {
        $regex = trim((string) Configuration::get(self::CFG_TEST_EMAIL_REGEX));

        return $regex !== '' ? $regex : self::DEFAULT_TEST_EMAIL_REGEX;
    }

    /**
     * Sprawdza, czy podany adres e-mail odpowiada ruchowi testowemu E2E.
     */
    public function isTestEmail(string $email): bool
    {
        $email = trim($email);
        if ($email === '') {
            return false;
        }
        $pattern = '/' . str_replace('/', '\/', $this->resolveTestEmailRegex()) . '/i';
        $result = @preg_match($pattern, $email);

        return $result === 1;
    }

    /**
     * Panel administracyjny w Back Office (Moduły -> Menedżer modułów -> Konfiguruj).
     */
    public function getContent(): string
    {
        $output = '';

        if (Tools::isSubmit('submitPsGa4Config')) {
            $measurementId = strtoupper(trim((string) Tools::getValue(self::CFG_MEASUREMENT_ID, '')));
            $consentMode = strtolower(trim((string) Tools::getValue(self::CFG_CONSENT_MODE, self::DEFAULT_CONSENT_MODE)));
            $debugMode = (int) Tools::getValue(self::CFG_DEBUG_MODE, 0) ? '1' : '0';
            $suppressTest = (int) Tools::getValue(self::CFG_SUPPRESS_TEST_TRAFFIC, 0) ? '1' : '0';
            $testRegex = trim((string) Tools::getValue(self::CFG_TEST_EMAIL_REGEX, self::DEFAULT_TEST_EMAIL_REGEX));

            if ($measurementId !== '' && !preg_match('/^G-[A-Z0-9]{4,20}$/', $measurementId)) {
                $output .= $this->displayError('Nieprawidłowy format Measurement ID. Oczekiwano np. G-XXXXXXXXXX.');
            } elseif (!in_array($consentMode, ['basic', 'advanced'], true)) {
                $output .= $this->displayError('Nieprawidłowy tryb Consent Mode v2 (dozwolone: basic lub advanced).');
            } elseif ($testRegex !== '' && @preg_match('/' . str_replace('/', '\/', $testRegex) . '/i', '') === false) {
                $output .= $this->displayError('Nieprawidłowe wyrażenie regularne dla adresów testowych E2E.');
            } else {
                Configuration::updateValue(self::CFG_MEASUREMENT_ID, $measurementId);
                Configuration::updateValue(self::CFG_CONSENT_MODE, $consentMode);
                Configuration::updateValue(self::CFG_DEBUG_MODE, $debugMode);
                Configuration::updateValue(self::CFG_SUPPRESS_TEST_TRAFFIC, $suppressTest);
                Configuration::updateValue(
                    self::CFG_TEST_EMAIL_REGEX,
                    $testRegex !== '' ? $testRegex : self::DEFAULT_TEST_EMAIL_REGEX
                );
                $output .= $this->displayConfirmation('Zapisano ustawienia modułu Google Analytics 4.');
            }
        }

        $info = $this->resolveMeasurementIdInfo();
        $activeMode = $this->resolveConsentMode();
        $activeDebug = $this->resolveDebugMode() ? 'Włączony' : 'Wyłączony (użyj ?ga_debug=1 w URL)';
        $statusBadge = $info['id'] !== ''
            ? '<span class="badge badge-success">Aktywny: ' . htmlspecialchars($info['id'], ENT_QUOTES, 'UTF-8') . '</span>'
            : ($info['invalid']
                ? '<span class="badge badge-danger">Nieprawidłowy format ID</span>'
                : '<span class="badge badge-warning">Brak ID — działa lokalny dataLayer i baner Consent Mode v2</span>');

        $output .= '<div class="panel">'
            . '<h3><i class="icon-bar-chart"></i> Status integracji Google Analytics 4 (W3 + D5)</h3>'
            . '<p>Measurement ID: ' . $statusBadge . '</p>'
            . '<p>Źródło konfiguracji: <strong>' . htmlspecialchars($info['source'], ENT_QUOTES, 'UTF-8') . '</strong></p>'
            . '<p>Tryb Consent Mode v2: <strong>' . htmlspecialchars($activeMode, ENT_QUOTES, 'UTF-8') . '</strong></p>'
            . '<p>Tryb DebugView: <strong>' . htmlspecialchars($activeDebug, ENT_QUOTES, 'UTF-8') . '</strong></p>'
            . '<p>Kluczowe zdarzenia D5: <code>sign_up</code> (rejestracja), <code>add_promo_to_cart</code> (produkt w promocji), <code>promo_banner_click</code> (kliknięcie baneru).</p>'
            . '<p>Wykluczanie ruchu E2E: ustawione zdarzenia dla kont testowych otrzymują parametr <code>traffic_type: "internal"</code>.</p>'
            . '</div>';

        return $output . $this->renderConfigForm();
    }

    private function renderConfigForm(): string
    {
        $fieldsForm = [
            'form' => [
                'legend' => [
                    'title' => $this->l('Ustawienia GA4 i Consent Mode v2'),
                    'icon' => 'icon-cogs',
                ],
                'input' => [
                    [
                        'type' => 'text',
                        'label' => $this->l('GA4 Measurement ID'),
                        'name' => self::CFG_MEASUREMENT_ID,
                        'desc' => $this->l('Format: G-XXXXXXXXXX. Zmienna GA4_MEASUREMENT_ID lub Docker secret (/run/secrets/ga4_measurement_id) ma wyższy priorytet niż wartość z panelu.'),
                    ],
                    [
                        'type' => 'select',
                        'label' => $this->l('Tryb Consent Mode v2'),
                        'name' => self::CFG_CONSENT_MODE,
                        'options' => [
                            'query' => [
                                ['id' => 'basic', 'name' => 'Basic (brak żądań i cookies przed zgodą — zalecany)'],
                                ['id' => 'advanced', 'name' => 'Advanced (pingi cookieless przed zgodą)'],
                            ],
                            'id' => 'id',
                            'name' => 'name',
                        ],
                    ],
                    [
                        'type' => 'switch',
                        'label' => $this->l('Wymuś tryb DebugView globalnie'),
                        'name' => self::CFG_DEBUG_MODE,
                        'is_bool' => true,
                        'desc' => $this->l('Na prezentacji lepiej używać ?ga_debug=1 w URL zamiast globalnego włączenia.'),
                        'values' => [
                            ['id' => 'dbg_on', 'value' => 1, 'label' => $this->l('Tak')],
                            ['id' => 'dbg_off', 'value' => 0, 'label' => $this->l('Nie')],
                        ],
                    ],
                    [
                        'type' => 'text',
                        'label' => $this->l('Wzorzec regex e-maili testowych (W4)'),
                        'name' => self::CFG_TEST_EMAIL_REGEX,
                        'desc' => $this->l('Konta pasujące do wzorca otrzymują traffic_type = "internal" oraz is_test_traffic = "true".'),
                    ],
                    [
                        'type' => 'switch',
                        'label' => $this->l('Całkowicie blokuj wysyłkę sieciową dla ruchu testowego E2E'),
                        'name' => self::CFG_SUPPRESS_TEST_TRAFFIC,
                        'is_bool' => true,
                        'desc' => $this->l('Gdy włączone, ruch testowy (poza trybem ?ga_debug=1) trafia tylko do lokalnego dataLayer bez ładowania gtag.js.'),
                        'values' => [
                            ['id' => 'sup_on', 'value' => 1, 'label' => $this->l('Tak')],
                            ['id' => 'sup_off', 'value' => 0, 'label' => $this->l('Nie')],
                        ],
                    ],
                ],
                'submit' => [
                    'title' => $this->l('Zapisz'),
                ],
            ],
        ];

        $helper = new HelperForm();
        $helper->show_toolbar = false;
        $helper->table = $this->table;
        $helper->module = $this;
        $helper->default_form_language = (int) Configuration::get('PS_LANG_DEFAULT');
        $helper->allow_employee_form_lang = (int) Configuration::get('PS_BO_ALLOW_EMPLOYEE_FORM_LANG');
        $helper->identifier = $this->identifier;
        $helper->submit_action = 'submitPsGa4Config';
        $helper->currentIndex = $this->context->link->getAdminLink('AdminModules', false)
            . '&configure=' . $this->name . '&tab_module=' . $this->tab . '&module_name=' . $this->name;
        $helper->token = Tools::getAdminTokenLite('AdminModules');
        $helper->fields_value = [
            self::CFG_MEASUREMENT_ID => (string) Configuration::get(self::CFG_MEASUREMENT_ID),
            self::CFG_CONSENT_MODE => (string) (Configuration::get(self::CFG_CONSENT_MODE) ?: self::DEFAULT_CONSENT_MODE),
            self::CFG_DEBUG_MODE => (int) Configuration::get(self::CFG_DEBUG_MODE),
            self::CFG_TEST_EMAIL_REGEX => $this->resolveTestEmailRegex(),
            self::CFG_SUPPRESS_TEST_TRAFFIC => (int) Configuration::get(self::CFG_SUPPRESS_TEST_TRAFFIC),
        ];

        return $helper->generateForm([$fieldsForm]);
    }

    /**
     * Wstrzykuje inicjalizację Consent Mode v2 (denied przed jakimikolwiek tagami),
     * konfigurację window.__MSQ_GA4_CONFIG__ oraz asynchroniczne ładowanie gtag.js.
     */
    public function hookDisplayHeader(): string
    {
        if (isset($this->context->controller)) {
            if (method_exists($this->context->controller, 'registerStylesheet')) {
                $this->context->controller->registerStylesheet(
                    'module-ps-ga4analytics-consent',
                    'modules/' . $this->name . '/views/css/ga4-consent.css',
                    [
                        'media' => 'all',
                        'priority' => 150,
                    ]
                );
            }
            if (method_exists($this->context->controller, 'registerJavascript')) {
                $this->context->controller->registerJavascript(
                    'module-ps-ga4analytics-tracker',
                    'modules/' . $this->name . '/views/js/ga4-tracker.js',
                    [
                        'position' => 'bottom',
                        'priority' => 150,
                    ]
                );
            }
        }

        $measurementId = $this->resolveMeasurementId();
        $consentMode = $this->resolveConsentMode();
        $debugMode = $this->resolveDebugMode();
        $suppressTestTraffic = $this->resolveSuppressTestTraffic();
        $controllerName = $this->getNormalizedControllerName();
        $currency = $this->resolveActiveCurrencyCode();
        $isTestTraffic = $this->detectTestTraffic();

        $pageEvents = [];
        $currentProduct = null;

        if ($controllerName === 'product') {
            $currentProduct = $this->buildCurrentProductContext();
            if ($currentProduct !== null && isset($currentProduct['item'])) {
                $item = $currentProduct['item'];
                $pageEvents[] = [
                    'name' => 'view_item',
                    'dedupeKey' => null,
                    'params' => [
                        'currency' => $currency,
                        'value' => round((float) $item['price'] * max(1, (int) $item['quantity']), 2),
                        'items' => [$item],
                    ],
                ];
            }
        }

        foreach ($this->buildCheckoutOrCartEvents($controllerName, $currency) as $evt) {
            $pageEvents[] = $evt;
        }

        if ($controllerName === 'orderconfirmation') {
            $purchaseEvent = $this->buildOrderPurchaseEvent(null, $isTestTraffic);
            if ($purchaseEvent !== null) {
                $pageEvents[] = $purchaseEvent;
                $this->purchaseEmittedInHeader = true;
            }
        }

        // Jednorazowe zdarzenie kluczowe sign_up (D5) przeniesione bezstanowo przez ciasteczko po HTTP 302
        if (isset($this->context->cookie) && isset($this->context->cookie->ga4_pending_signup)) {
            $rawSignup = (string) $this->context->cookie->ga4_pending_signup;
            $this->context->cookie->__unset('ga4_pending_signup');
            $this->context->cookie->write();
            $signupData = json_decode($rawSignup, true);
            if (is_array($signupData)) {
                if (!empty($signupData['is_test'])) {
                    $isTestTraffic = true;
                }
                $customerId = (int) ($signupData['customer_id'] ?? 0);
                $ts = (int) ($signupData['ts'] ?? time());
                $dedupeId = $customerId > 0 ? (string) $customerId : (string) $ts;
                $pageEvents[] = [
                    'name' => 'sign_up',
                    'dedupeKey' => 'sign_up_' . $dedupeId,
                    'params' => [
                        'method' => (string) ($signupData['method'] ?? 'registration_form'),
                    ],
                ];
            }
        }

        $privacyPolicyUrl = '/pl/content/2-polityka-prywatnosci';
        if (isset($this->context->link) && method_exists($this->context->link, 'getCMSLink')) {
            try {
                $cmsLink = (string) $this->context->link->getCMSLink(2);
                if ($cmsLink !== '') {
                    $privacyPolicyUrl = $cmsLink;
                }
            } catch (\Throwable $e) {
                // Pozostaw domyślny link strony Polityka prywatności (CMS ID 2).
            }
        }

        $configPayload = [
            'measurementId' => $measurementId,
            'consentMode' => $consentMode,
            'debugMode' => $debugMode,
            'suppressTestTraffic' => $suppressTestTraffic,
            'isTestTraffic' => $isTestTraffic,
            'trafficType' => $isTestTraffic ? 'internal' : 'external',
            'currency' => $currency,
            'controller' => $controllerName,
            'privacyPolicyUrl' => $privacyPolicyUrl,
            'cookieName' => 'mosquito_cookie_consent',
            'storageKey' => 'mosquito_cookie_consent_v2',
            'cartSnapshot' => $this->buildCartSnapshot(),
            'currentProduct' => $currentProduct,
            'pageEvents' => $pageEvents,
        ];

        $jsonFlags = JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES;
        $jsonConfig = json_encode($configPayload, $jsonFlags);
        if ($jsonConfig === false) {
            $jsonConfig = '{}';
        }

        return "<script data-keepinline=\"true\">\n"
            . "(function(){\n"
            . "  window.dataLayer = window.dataLayer || [];\n"
            . "  window.gtag = window.gtag || function(){window.dataLayer.push(arguments);};\n"
            . "  window.gtag('consent', 'default', {\n"
            . "    ad_storage: 'denied',\n"
            . "    ad_user_data: 'denied',\n"
            . "    ad_personalization: 'denied',\n"
            . "    analytics_storage: 'denied',\n"
            . "    functionality_storage: 'granted',\n"
            . "    security_storage: 'granted',\n"
            . "    wait_for_update: 500\n"
            . "  });\n"
            . "  var cfg = " . $jsonConfig . ";\n"
            . "  window.__MSQ_GA4_CONFIG__ = cfg;\n"
            . "  function readStoredConsent(){\n"
            . "    try {\n"
            . "      var raw = window.localStorage.getItem(cfg.storageKey);\n"
            . "      if (raw) { var parsed = JSON.parse(raw); if (parsed && parsed.essential) return parsed; }\n"
            . "    } catch (e) {}\n"
            . "    var m = document.cookie.match(new RegExp('(?:^|; )' + cfg.cookieName + '=([^;]*)'));\n"
            . "    if (m && m[1]) {\n"
            . "      try { var cp = JSON.parse(decodeURIComponent(m[1])); if (cp && cp.essential) return cp; } catch (e) {}\n"
            . "    }\n"
            . "    return null;\n"
            . "  }\n"
            . "  var saved = readStoredConsent();\n"
            . "  if (saved) {\n"
            . "    window.gtag('consent', 'update', {\n"
            . "      analytics_storage: saved.analytics ? 'granted' : 'denied',\n"
            . "      ad_storage: saved.marketing ? 'granted' : 'denied',\n"
            . "      ad_user_data: saved.marketing ? 'granted' : 'denied',\n"
            . "      ad_personalization: saved.marketing ? 'granted' : 'denied'\n"
            . "    });\n"
            . "  }\n"
            . "  var q = new URLSearchParams(window.location.search || '');\n"
            . "  var dbgParam = q.get('ga_debug');\n"
            . "  var isDbg = Boolean(cfg.debugMode);\n"
            . "  try {\n"
            . "    if (dbgParam === '1' || dbgParam === 'true') { window.sessionStorage.setItem('msq_ga4_debug', '1'); isDbg = true; }\n"
            . "    else if (dbgParam === '0' || dbgParam === 'false') { window.sessionStorage.removeItem('msq_ga4_debug'); isDbg = Boolean(cfg.debugMode); }\n"
            . "    else if (window.sessionStorage.getItem('msq_ga4_debug') === '1') { isDbg = true; }\n"
            . "  } catch (e) {}\n"
            . "  var ttParam = q.get('traffic_type');\n"
            . "  var isTest = Boolean(cfg.isTestTraffic);\n"
            . "  try {\n"
            . "    if (ttParam === 'internal') { window.sessionStorage.setItem('msq_ga4_traffic_type', 'internal'); isTest = true; }\n"
            . "    else if (ttParam === 'external') { window.sessionStorage.removeItem('msq_ga4_traffic_type'); isTest = Boolean(cfg.isTestTraffic); }\n"
            . "    else if (window.sessionStorage.getItem('msq_ga4_traffic_type') === 'internal') { isTest = true; }\n"
            . "  } catch (e) {}\n"
            . "  var canLoadGtag = Boolean(cfg.measurementId) && (cfg.consentMode === 'advanced' || (saved && saved.analytics)) && !(cfg.suppressTestTraffic && isTest && !isDbg);\n"
            . "  if (canLoadGtag) {\n"
            . "    window['ga-disable-' + cfg.measurementId] = false;\n"
            . "    var s = document.createElement('script');\n"
            . "    s.async = true;\n"
            . "    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(cfg.measurementId);\n"
            . "    s.setAttribute('data-ga4-loader', cfg.measurementId);\n"
            . "    document.head.appendChild(s);\n"
            . "    var gCfg = { send_page_view: true };\n"
            . "    if (isDbg) { gCfg.debug_mode = true; }\n"
            . "    if (isTest) { gCfg.traffic_type = 'internal'; gCfg.is_test_traffic = 'true'; }\n"
            . "    window.gtag('js', new Date());\n"
            . "    window.gtag('config', cfg.measurementId, gCfg);\n"
            . "    window.__MSQ_GA4_GTAG_LOADED__ = true;\n"
            . "  }\n"
            . "})();\n"
            . "</script>\n";
    }

    /**
     * Zapisuje w zaszyfrowanym ciasteczku PrestaShop jednorazowy znacznik rejestracji (D5: sign_up),
     * aby bezpiecznie przetrwał przekierowanie HTTP 302 oraz działał bezstanowo na wielu replikach Swarm.
     */
    public function hookActionCustomerAccountAdd(array $params): void
    {
        if (!isset($this->context->cookie)) {
            return;
        }

        $customer = $params['newCustomer'] ?? ($this->context->customer ?? null);
        $idCustomer = ($customer instanceof Customer) ? (int) $customer->id : 0;
        $email = ($customer instanceof Customer) ? (string) ($customer->email ?? '') : '';
        $controllerName = $this->getNormalizedControllerName();
        $method = $controllerName === 'order' ? 'checkout' : 'registration_form';

        $payload = json_encode(
            [
                'method' => $method,
                'customer_id' => $idCustomer,
                'is_test' => $this->isTestEmail($email),
                'ts' => time(),
            ],
            JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
        );

        if ($payload !== false) {
            $this->context->cookie->__set('ga4_pending_signup', $payload);
            $this->context->cookie->write();
        }
    }

    /**
     * Zapasowa emisja zdarzenia purchase, jeśli nie udało się go zbudować w hookDisplayHeader.
     */
    public function hookDisplayOrderConfirmation(array $params): string
    {
        if ($this->purchaseEmittedInHeader) {
            return '';
        }

        $order = $params['order'] ?? null;
        if (!$order instanceof Order || !Validate::isLoadedObject($order)) {
            return '';
        }

        $isTest = $this->detectTestTraffic();
        $purchaseEvent = $this->buildOrderPurchaseEvent($order, $isTest);
        if ($purchaseEvent === null) {
            return '';
        }

        $jsonFlags = JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES;
        $jsonEvent = json_encode($purchaseEvent, $jsonFlags);
        if ($jsonEvent === false) {
            return '';
        }

        return "<script data-keepinline=\"true\">\n"
            . "(function(){\n"
            . '  var evt = ' . $jsonEvent . ";\n"
            . "  if (window.__MSQ_GA4_TRACKER__ && typeof window.__MSQ_GA4_TRACKER__.pushEvent === 'function') {\n"
            . "    window.__MSQ_GA4_TRACKER__.pushEvent(evt.name, evt.params, evt.dedupeKey);\n"
            . "  } else {\n"
            . "    window.__MSQ_GA4_CONFIG__ = window.__MSQ_GA4_CONFIG__ || { pageEvents: [] };\n"
            . "    window.__MSQ_GA4_CONFIG__.pageEvents = window.__MSQ_GA4_CONFIG__.pageEvents || [];\n"
            . "    window.__MSQ_GA4_CONFIG__.pageEvents.push(evt);\n"
            . "  }\n"
            . "})();\n"
            . "</script>\n";
    }

    private function getNormalizedControllerName(): string
    {
        $raw = '';
        if (isset($this->context->controller) && isset($this->context->controller->php_self)) {
            $raw = (string) $this->context->controller->php_self;
        }
        if ($raw === '') {
            $raw = (string) Tools::getValue('controller', '');
        }

        return strtolower(str_replace(['-', '_'], '', $raw));
    }

    private function resolveActiveCurrencyCode(): string
    {
        if (isset($this->context->currency->iso_code) && trim((string) $this->context->currency->iso_code) !== '') {
            return strtoupper(trim((string) $this->context->currency->iso_code));
        }
        $defaultId = (int) Configuration::get('PS_CURRENCY_DEFAULT');
        if ($defaultId > 0) {
            $c = new Currency($defaultId);
            if (Validate::isLoadedObject($c) && $c->iso_code) {
                return strtoupper((string) $c->iso_code);
            }
        }

        return 'PLN';
    }

    private function detectTestTraffic(): bool
    {
        if (strtolower((string) Tools::getValue('traffic_type', '')) === 'internal') {
            return true;
        }

        if (isset($this->context->customer) && $this->context->customer instanceof Customer) {
            $email = (string) ($this->context->customer->email ?? '');
            if ($this->isTestEmail($email)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Buduje ustandaryzowany obiekt pozycji GA4 (items[]) oraz metadane rabatu.
     * item_id zawsze ma postać (string) $idProduct (spójny w całym lejku).
     *
     * @return array<string, mixed>|null
     */
    public function buildCatalogItem(
        int $idProduct,
        int $idProductAttribute = 0,
        int $quantity = 1,
        ?float $unitPriceTaxIncl = null,
        ?float $regularPriceTaxIncl = null
    ): ?array {
        if ($idProduct <= 0) {
            return null;
        }

        $idLang = (int) ($this->context->language->id ?? Configuration::get('PS_LANG_DEFAULT')) ?: 1;
        $idShop = (int) ($this->context->shop->id ?? 1) ?: 1;

        $product = new Product($idProduct, false, $idLang, $idShop);
        if (!Validate::isLoadedObject($product)) {
            return null;
        }

        $quantity = max(1, $quantity);
        $price = $unitPriceTaxIncl !== null
            ? max(0.0, (float) $unitPriceTaxIncl)
            : max(0.0, (float) Product::getPriceStatic($idProduct, true, $idProductAttribute > 0 ? $idProductAttribute : null, 6, null, false, true, 1));
        $regularPrice = $regularPriceTaxIncl !== null
            ? max(0.0, (float) $regularPriceTaxIncl)
            : max(0.0, (float) Product::getPriceStatic($idProduct, true, $idProductAttribute > 0 ? $idProductAttribute : null, 6, null, false, false, 1));

        $price = round($price, 2);
        $regularPrice = round(max($regularPrice, $price), 2);
        $discountUnit = round(max(0.0, $regularPrice - $price), 2);
        $hasDiscount = $discountUnit >= 0.01;
        $discountPercent = ($hasDiscount && $regularPrice > 0.0)
            ? round(($discountUnit / $regularPrice) * 100.0, 1)
            : 0.0;

        $name = is_array($product->name) ? (string) ($product->name[$idLang] ?? reset($product->name)) : (string) $product->name;
        $brand = (int) $product->id_manufacturer > 0
            ? (string) (Manufacturer::getNameById((int) $product->id_manufacturer) ?: 'Mosquito')
            : 'Mosquito';

        $categoryName = '';
        if ((int) $product->id_category_default > 0) {
            $categoryName = (string) Db::getInstance()->getValue(
                'SELECT `name` FROM `' . _DB_PREFIX_ . 'category_lang`
                 WHERE `id_category` = ' . (int) $product->id_category_default . '
                   AND `id_lang` = ' . $idLang . '
                   AND `id_shop` = ' . $idShop
            );
        }

        $variant = '';
        if ($idProductAttribute > 0) {
            $attrs = Product::getAttributesParams($idProduct, $idProductAttribute);
            if (is_array($attrs) && !empty($attrs)) {
                $parts = [];
                foreach ($attrs as $attr) {
                    if (!empty($attr['name'])) {
                        $parts[] = trim((string) $attr['name']);
                    }
                }
                $variant = implode(' - ', $parts);
            }
        }

        $gaItem = [
            'item_id' => (string) $idProduct,
            'item_name' => trim($name),
            'item_brand' => trim($brand) !== '' ? trim($brand) : 'Mosquito',
            'price' => $price,
            'quantity' => $quantity,
        ];
        if ($categoryName !== '') {
            $gaItem['item_category'] = trim($categoryName);
        }
        if ($variant !== '') {
            $gaItem['item_variant'] = $variant;
        }
        if ($hasDiscount) {
            $gaItem['discount'] = $discountUnit;
        }

        return [
            'item' => $gaItem,
            'id_product' => $idProduct,
            'id_product_attribute' => $idProductAttribute,
            'has_discount' => $hasDiscount,
            'regular_price' => $regularPrice,
            'discount_unit' => $discountUnit,
            'discount_percent' => $discountPercent,
        ];
    }

    /**
     * Buduje bieżący kontekst karty produktu (w tym słownik kombinacji dla przełącznika rozmiarów).
     *
     * @return array<string, mixed>|null
     */
    private function buildCurrentProductContext(): ?array
    {
        $idProduct = (int) Tools::getValue('id_product', 0);
        if ($idProduct <= 0) {
            return null;
        }

        $idAttr = (int) Tools::getValue('id_product_attribute', 0);
        if ($idAttr <= 0) {
            $idAttr = (int) Product::getDefaultAttribute($idProduct);
        }

        $entry = $this->buildCatalogItem($idProduct, $idAttr, 1);
        if ($entry === null) {
            return null;
        }

        $combinations = [];
        try {
            $rows = Db::getInstance()->executeS(
                'SELECT `id_product_attribute` FROM `' . _DB_PREFIX_ . 'product_attribute` WHERE `id_product` = ' . $idProduct
            ) ?: [];
            foreach ($rows as $row) {
                $attrId = (int) $row['id_product_attribute'];
                $combEntry = $this->buildCatalogItem($idProduct, $attrId, 1);
                if ($combEntry !== null) {
                    $combinations[(string) $attrId] = $combEntry;
                }
            }
        } catch (\Throwable $e) {
            $combinations = [];
        }

        $entry['combinations'] = $combinations;

        return $entry;
    }

    /**
     * Buduje migawkę koszyka indeksowaną kluczem "{id_product}:{id_product_attribute}".
     *
     * @return array<string, array<string, mixed>>
     */
    private function buildCartSnapshot(): array
    {
        $snapshot = [];
        if (!isset($this->context->cart) || !$this->context->cart instanceof Cart || (int) $this->context->cart->id <= 0) {
            return $snapshot;
        }

        try {
            $products = $this->context->cart->getProducts();
            if (!is_array($products)) {
                return $snapshot;
            }
            foreach ($products as $prod) {
                $idProduct = (int) ($prod['id_product'] ?? 0);
                $idAttr = (int) ($prod['id_product_attribute'] ?? 0);
                $qty = max(1, (int) ($prod['cart_quantity'] ?? $prod['quantity'] ?? 1));
                $price = isset($prod['price_wt']) ? (float) $prod['price_wt'] : null;
                $regularPrice = isset($prod['price_without_reduction']) ? (float) $prod['price_without_reduction'] : null;

                $entry = $this->buildCatalogItem($idProduct, $idAttr, $qty, $price, $regularPrice);
                if ($entry === null) {
                    continue;
                }

                $key = $idProduct . ':' . $idAttr;
                $entry['quantity'] = $qty;
                $snapshot[$key] = $entry;
            }
        } catch (\Throwable $e) {
            return [];
        }

        return $snapshot;
    }

    /**
     * Buduje zdarzenia view_cart i begin_checkout dla stron koszyka oraz kasy.
     *
     * @return array<int, array<string, mixed>>
     */
    private function buildCheckoutOrCartEvents(string $controllerName, string $currency): array
    {
        if (!in_array($controllerName, ['cart', 'order'], true)) {
            return [];
        }
        if (!isset($this->context->cart) || !$this->context->cart instanceof Cart || (int) $this->context->cart->id <= 0) {
            return [];
        }

        $snapshot = $this->buildCartSnapshot();
        if (empty($snapshot)) {
            return [];
        }

        $items = [];
        $totalValue = 0.0;
        $sigParts = [];
        foreach ($snapshot as $key => $entry) {
            $item = $entry['item'];
            $items[] = $item;
            $totalValue += (float) $item['price'] * (int) $item['quantity'];
            $sigParts[] = $key . 'x' . (int) $item['quantity'];
        }
        sort($sigParts);

        $params = [
            'currency' => $currency,
            'value' => round($totalValue, 2),
            'items' => $items,
        ];

        $coupon = $this->extractFirstCouponCode($this->context->cart);
        if ($coupon !== '') {
            $params['coupon'] = $coupon;
        }

        if ($controllerName === 'cart') {
            return [
                [
                    'name' => 'view_cart',
                    'dedupeKey' => null,
                    'params' => $params,
                ],
            ];
        }

        return [
            [
                'name' => 'begin_checkout',
                'dedupeKey' => 'begin_checkout_' . (int) $this->context->cart->id . '_' . md5(implode('|', $sigParts)),
                'params' => $params,
            ],
        ];
    }

    /**
     * Buduje zdarzenie purchase na stronie potwierdzenia zamówienia (weryfikując secure_key).
     *
     * @return array<string, mixed>|null
     */
    private function buildOrderPurchaseEvent(?Order $orderObj, bool &$isTestTraffic): ?array
    {
        $order = $orderObj;
        if ($order === null) {
            $idOrder = (int) Tools::getValue('id_order', 0);
            if ($idOrder <= 0) {
                $idCart = (int) Tools::getValue('id_cart', 0);
                if ($idCart > 0) {
                    $idOrder = (int) Order::getIdByCartId($idCart);
                }
            }
            if ($idOrder <= 0) {
                return null;
            }
            $order = new Order($idOrder);
            if (!Validate::isLoadedObject($order)) {
                return null;
            }
            $key = (string) Tools::getValue('key', '');
            if ($key === '' || !hash_equals((string) $order->secure_key, $key)) {
                return null;
            }
        }

        if (!Validate::isLoadedObject($order)) {
            return null;
        }

        $customer = new Customer((int) $order->id_customer);
        if (Validate::isLoadedObject($customer) && $this->isTestEmail((string) $customer->email)) {
            $isTestTraffic = true;
        }

        $currencyObj = new Currency((int) $order->id_currency);
        $currencyCode = (Validate::isLoadedObject($currencyObj) && $currencyObj->iso_code)
            ? strtoupper((string) $currencyObj->iso_code)
            : $this->resolveActiveCurrencyCode();

        $transactionId = trim((string) ($order->reference ?: $order->id));
        $totalIncl = round((float) $order->total_paid_tax_incl, 2);
        $totalExcl = round((float) $order->total_paid_tax_excl, 2);
        $tax = round(max(0.0, $totalIncl - $totalExcl), 2);
        $shipping = round((float) $order->total_shipping_tax_incl, 2);

        $items = [];
        $details = $order->getProductsDetail();
        if (is_array($details)) {
            foreach ($details as $detail) {
                $idProduct = (int) ($detail['product_id'] ?? 0);
                $idAttr = (int) ($detail['product_attribute_id'] ?? 0);
                $qty = max(1, (int) ($detail['product_quantity'] ?? 1));
                $unitPrice = (float) ($detail['unit_price_tax_incl'] ?? 0.0);
                $origPrice = isset($detail['original_product_price']) && (float) $detail['original_product_price'] > 0
                    ? (float) $detail['original_product_price']
                    : null;

                $entry = $this->buildCatalogItem($idProduct, $idAttr, $qty, $unitPrice, $origPrice);
                if ($entry !== null) {
                    $items[] = $entry['item'];
                } elseif ($idProduct > 0) {
                    $items[] = [
                        'item_id' => (string) $idProduct,
                        'item_name' => trim((string) ($detail['product_name'] ?? 'Produkt')),
                        'item_brand' => 'Mosquito',
                        'price' => round($unitPrice, 2),
                        'quantity' => $qty,
                    ];
                }
            }
        }

        $params = [
            'transaction_id' => $transactionId,
            'value' => $totalIncl,
            'tax' => $tax,
            'shipping' => $shipping,
            'currency' => $currencyCode,
            'items' => $items,
        ];

        $cartRules = $order->getCartRules();
        if (is_array($cartRules) && !empty($cartRules)) {
            $codes = [];
            foreach ($cartRules as $rule) {
                if (!empty($rule['name'])) {
                    $codes[] = (string) $rule['name'];
                }
            }
            if (!empty($codes)) {
                $params['coupon'] = implode(',', $codes);
            }
        }

        return [
            'name' => 'purchase',
            'dedupeKey' => 'purchase_' . $transactionId,
            'params' => $params,
        ];
    }

    private function extractFirstCouponCode(Cart $cart): string
    {
        try {
            $rules = $cart->getCartRules(CartRule::FILTER_ACTION_ALL, false);
            if (is_array($rules)) {
                foreach ($rules as $rule) {
                    if (!empty($rule['code'])) {
                        return trim((string) $rule['code']);
                    }
                }
            }
        } catch (\Throwable $e) {
            return '';
        }

        return '';
    }
}
