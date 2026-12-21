#!/usr/bin/env bash
# deploy/deploy.sh
# Aktualizacja usługi PrestaShop na klastrze Docker Swarm (Wymaganie D2)
#
# Użycie:
#   ./deploy/deploy.sh <tag-obrazu>
#   np. ./deploy/deploy.sh sha-abc1234
#
# Opcjonalne zmienne środowiskowe:
#   STACK_NAME       nazwa stacku Docker Swarm (domyślnie: mosquito)
#   SERVICE_NAME     nazwa usługi w stacku (domyślnie: prestashop)
#   SHOP_IMAGE_REPO  adres obrazu w GHCR (domyślnie: ghcr.io/sk1pp3rr/mosquito-shop)

set -euo pipefail

IMAGE_TAG="${1:-${IMAGE_TAG:-}}"
STACK_NAME="${STACK_NAME:-mosquito}"
SERVICE_NAME="${SERVICE_NAME:-prestashop}"
SHOP_IMAGE_REPO="${SHOP_IMAGE_REPO:-ghcr.io/sk1pp3rr/mosquito-shop}"

if [[ -z "${IMAGE_TAG}" ]]; then
  echo "Błąd: nie podano tagu obrazu." >&2
  echo "Użycie: $0 <tag-obrazu> (np. sha-abc1234)" >&2
  exit 1
fi

if [[ "${IMAGE_TAG}" == "latest" ]]; then
  echo "Błąd: tag 'latest' jest niedozwolony (wymaganie W1). Podaj konkretną wersję lub tag sha-<commit>." >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Błąd: brak polecenia 'docker' w PATH." >&2
  exit 1
fi

FULL_IMAGE="${SHOP_IMAGE_REPO}:${IMAGE_TAG}"
FULL_SERVICE="${STACK_NAME}_${SERVICE_NAME}"

echo "Sprawdzanie istnienia usługi ${FULL_SERVICE} w Docker Swarm..."
if ! docker service inspect "${FULL_SERVICE}" >/dev/null 2>&1; then
  echo "Błąd: usługa '${FULL_SERVICE}' nie istnieje (czy stack '${STACK_NAME}' jest wdrożony i masz aktywny kontekst klastra?)." >&2
  exit 1
fi

echo "Aktualizacja usługi '${FULL_SERVICE}' do obrazu '${FULL_IMAGE}'..."
docker service update \
  --image "${FULL_IMAGE}" \
  --detach=false \
  "${FULL_SERVICE}"

echo "Gotowe. Aktualny status usługi '${FULL_SERVICE}':"
docker service ps "${FULL_SERVICE}" --no-trunc
