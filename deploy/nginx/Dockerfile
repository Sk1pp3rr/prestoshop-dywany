# Kopia Nginx dla klastra Swarm. Obraz bazowy jest przypięty, konfiguracja jest w obrazie.
# Certyfikaty SSL nie wchodzą do obrazu: stack podaje je jako Docker secrets.
FROM nginx:1.27-alpine

ENV HTTPS_PUBLIC_PORT=8443 \
    NGINX_ENVSUBST_FILTER=HTTPS_PUBLIC_PORT

COPY nginx.conf.template /etc/nginx/templates/default.conf.template
