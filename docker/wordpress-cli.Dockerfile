FROM wordpress:cli-php8.4

USER root
RUN apk add --no-cache mariadb-connector-c
