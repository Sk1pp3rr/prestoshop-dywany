# Etap 1: gotowy PrestaShop, z którego usuwamy instalator
FROM prestashop/prestashop:8.2.9-8.1-apache AS source
RUN rm -rf /var/www/html/install /var/www/html/install-dev

# Etap 2: czysty system z Apache i PHP, bez plików sklepu
FROM prestashop/base:8.1-apache
ENV PS_VERSION=8.2.9
# kopiujemy sklep już bez instalatora
COPY --from=source --chown=www-data:www-data /var/www/html/ /var/www/html/
# dokładamy Wasz motyw i moduł
COPY --chown=www-data:www-data shop/themes/classic-fashion /var/www/html/themes/classic-fashion
COPY --chown=www-data:www-data shop/modules/ps_omnibusprice /var/www/html/modules/ps_omnibusprice
COPY --chown=www-data:www-data shop/translations/pl-PL /var/www/html/translations/pl-PL
COPY --chown=www-data:www-data shop/mails/pl /var/www/html/mails/pl