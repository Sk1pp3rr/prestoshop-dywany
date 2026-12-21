# Etap 1: gotowy PrestaShop, z którego usuwamy instalator i zbędne pliki
FROM prestashop/prestashop:8.2.9-8.1-apache AS source
RUN rm -rf /var/www/html/install /var/www/html/install-dev \
    /var/www/html/var/cache/* /var/www/html/var/logs/* \
    /var/www/html/docs /var/www/html/INSTALL.txt /var/www/html/LICENSES \
    /var/www/html/Makefile /var/www/html/.php-cs-fixer.dist.php /var/www/html/phpstan.neon.dist \
    /var/www/html/themes/package-lock.json && \
    find /var/www/html/localization/CLDR/core/common/main -type f ! -name 'en*.xml' ! -name 'pl*.xml' ! -name 'root.xml' -delete && \
    find /var/www/html/vendor -type d \( -name "tests" -o -name "Tests" -o -name "docs" -o -name "doc" \) -exec rm -rf {} + && \
    find /var/www/html -name "*.map" -delete

# Etap 2: lekki obraz bazowy PHP 8.2 + Apache (zamiast prestashop/base ~1.2 GB)
FROM php:8.2-apache

ENV PS_VERSION=8.2.9 \
    PS_DOMAIN="<to be defined>" \
    DB_SERVER="<to be defined>" \
    DB_PORT=3306 \
    DB_NAME=prestashop \
    DB_PREFIX=ps_ \
    PS_LANGUAGE=pl \
    PS_COUNTRY=PL \
    PS_ALL_LANGUAGES=0 \
    PS_INSTALL_AUTO=0 \
    PS_ERASE_DB=0 \
    PS_INSTALL_DB=0 \
    PS_DEV_MODE=0 \
    PS_HOST_MODE=0 \
    PS_DEMO_MODE=0 \
    PS_ENABLE_SSL=0 \
    PS_HANDLE_DYNAMIC_DOMAIN=0 \
    PS_FOLDER_ADMIN=admin \
    PS_FOLDER_INSTALL=install

COPY --from=mlocati/php-extension-installer:2 /usr/bin/install-php-extensions /usr/local/bin/
RUN install-php-extensions bcmath gd intl opcache pdo_mysql soap zip && \
    rm -f /usr/local/bin/install-php-extensions && \
    a2enmod rewrite headers deflate && \
    printf '<Directory /var/www/html>\n\tAllowOverride All\n</Directory>\n' > /etc/apache2/conf-available/prestashop.conf && \
    a2enconf prestashop

# Konfiguracja PHP i skrypty startowe z obrazu bazowego PrestaShop
COPY --from=source /usr/local/etc/php/php.ini /usr/local/etc/php/php.ini
COPY --from=source /tmp/docker_run.sh /tmp/docker_branch_run.sh /tmp/docker_nightly_run.sh /tmp/ps-extractor.sh /tmp/
COPY --from=source /tmp/defines_custom.inc.php /tmp/docker_updt_ps_domains.php /tmp/
RUN chown www-data:www-data /tmp/defines_custom.inc.php /tmp/docker_updt_ps_domains.php

# Sklep bez instalatora + motyw, moduł i tłumaczenia PL
COPY --from=source --chown=www-data:www-data /var/www/html/ /var/www/html/
COPY --chown=www-data:www-data shop/themes/classic-fashion /var/www/html/themes/classic-fashion
COPY --chown=www-data:www-data shop/modules/ps_omnibusprice /var/www/html/modules/ps_omnibusprice
COPY --chown=www-data:www-data shop/modules/ps_ga4analytics /var/www/html/modules/ps_ga4analytics
COPY --chown=www-data:www-data shop/translations/pl-PL /var/www/html/translations/pl-PL
COPY --chown=www-data:www-data shop/mails/pl /var/www/html/mails/pl
COPY shop/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

CMD ["/usr/local/bin/docker-entrypoint.sh"]
