#!/bin/sh
set -eu

if [ -n "${DB_PASSWD_FILE:-}" ] && [ -f "${DB_PASSWD_FILE}" ]; then
  export DB_PASSWD="$(cat "${DB_PASSWD_FILE}")"
fi

ENSURE_SCRIPT="/var/www/html/modules/ps_ga4analytics/cli/ensure_installed.php"

if [ -f "${ENSURE_SCRIPT}" ]; then
  (
    attempts=0
    max_attempts=120
    while [ "${attempts}" -lt "${max_attempts}" ]; do
      if [ -f /var/www/html/app/config/parameters.php ] && [ ! -f /var/www/html/install.lock ]; then
        if su -s /bin/sh www-data -c "php -d memory_limit=256M ${ENSURE_SCRIPT}" 2>&1; then
          break
        fi
      fi
      attempts=$((attempts + 1))
      sleep 3
    done
  ) &
fi

exec /tmp/docker_run.sh "$@"
