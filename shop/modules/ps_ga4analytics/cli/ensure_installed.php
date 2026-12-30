<?php
/**
 * Idempotentny skrypt CLI zapewniający instalację i aktywację modułu ps_ga4analytics
 * oraz wyłączenie konfliktującego natywnego modułu ps_googleanalytics.
 *
 * Uruchamiany automatycznie przez shop/docker-entrypoint.sh (również na klastrze Swarm)
 * oraz ręcznie z deploy/activate-theme.sh.
 */
if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("Ten skrypt można uruchamiać wyłącznie z linii poleceń (CLI).\n");
}

$shopRoot = '/var/www/html';
$parametersFile = $shopRoot . '/app/config/parameters.php';
$configFile = $shopRoot . '/config/config.inc.php';
$moduleMainFile = $shopRoot . '/modules/ps_ga4analytics/ps_ga4analytics.php';
$consoleFile = $shopRoot . '/bin/console';

if (!is_file($parametersFile) || !is_file($configFile) || !is_file($moduleMainFile)) {
    fwrite(STDERR, "[ps_ga4analytics] Brak plików instalacyjnych PrestaShop lub modułu.\n");
    exit(1);
}

try {
    require_once $configFile;
} catch (\Throwable $e) {
    fwrite(STDERR, '[ps_ga4analytics] Nie udało się zainicjować PrestaShop: ' . $e->getMessage() . "\n");
    exit(1);
}

try {
    $db = Db::getInstance();
    $tableCheck = $db->getValue(
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = '" . pSQL(_DB_PREFIX_ . 'module') . "'"
    );
    if ((int) $tableCheck === 0) {
        fwrite(STDERR, "[ps_ga4analytics] Tabela modułów jeszcze nie istnieje.\n");
        exit(1);
    }

    $changed = false;
    $existingId = (int) $db->getValue(
        "SELECT `id_module` FROM `" . _DB_PREFIX_ . "module` WHERE `name` = 'ps_ga4analytics'"
    );

    if ($existingId === 0) {
        if (is_file($consoleFile)) {
            $cmd = 'php -d memory_limit=512M ' . escapeshellarg($consoleFile) . ' --env=prod --no-debug prestashop:module install ps_ga4analytics 2>&1';
            $output = [];
            $exitCode = 0;
            exec($cmd, $output, $exitCode);
            if ($exitCode !== 0) {
                fwrite(STDERR, "[ps_ga4analytics] Instalacja przez bin/console nie powiodła się (kod {$exitCode}):\n" . implode("\n", $output) . "\n");
                exit(1);
            }
            $changed = true;
        } else {
            require_once $moduleMainFile;
            $installer = new Ps_Ga4analytics();
            if (!$installer->install()) {
                fwrite(STDERR, "[ps_ga4analytics] Instalacja modułu nie powiodła się.\n");
                exit(1);
            }
            $changed = true;
        }
    }

    require_once $moduleMainFile;
    $module = new Ps_Ga4analytics();
    $module->id = (int) $db->getValue(
        "SELECT `id_module` FROM `" . _DB_PREFIX_ . "module` WHERE `name` = 'ps_ga4analytics'"
    );

    if ($module->ensureSetup()) {
        $changed = true;
    }

    if ($changed) {
        $cacheDir = $shopRoot . '/var/cache';
        if (is_dir($cacheDir)) {
            $iterator = new \RecursiveIteratorIterator(
                new \RecursiveDirectoryIterator($cacheDir, \FilesystemIterator::SKIP_DOTS),
                \RecursiveIteratorIterator::CHILD_FIRST
            );
            foreach ($iterator as $item) {
                $path = $item->getPathname();
                if ($item->isDir() && !$item->isLink()) {
                    @rmdir($path);
                } else {
                    @unlink($path);
                }
            }
        }
        fwrite(STDOUT, "[ps_ga4analytics] Zastosowano konfigurację (v{$module->version}) i wyczyszczono cache.\n");
    } else {
        fwrite(STDOUT, "[ps_ga4analytics] Brak zmian — moduł v{$module->version} jest już skonfigurowany.\n");
    }

    exit(0);
} catch (\Throwable $e) {
    fwrite(STDERR, '[ps_ga4analytics] Błąd konfiguracji: ' . $e->getMessage() . "\n");
    exit(1);
}
