#!/bin/sh
set -eu

node scripts/migrate.ts

if [ "${STAGING_MAILPIT:-false}" = true ]; then
  if [ -n "${STAGING_ADMIN_HASH:-}" ]; then
    node scripts/create-admin.ts --bootstrap-staging
    unset STAGING_ADMIN_HASH
  fi
  # Only the container console can reach this disposable test mailbox.
  umask 077
  maildir=$(mktemp -d)
  openssl req -newkey rsa:2048 -nodes -x509 -days 3650 -sha256 \
    -subj /CN=localhost -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' \
    -keyout "$maildir/key.pem" -out "$maildir/cert.pem" >/dev/null 2>&1
  env -i PATH="$PATH" HOME="$maildir" mailpit --smtp 127.0.0.1:1025 \
    --listen 127.0.0.1:8025 --smtp-tls-cert "$maildir/cert.pem" \
    --smtp-tls-key "$maildir/key.pem" --smtp-require-starttls --max 100 &
  export SMTP_HOST=127.0.0.1 SMTP_PORT=1025 SMTP_REQUIRE_TLS=true SMTP_SECURE=false
  unset SMTP_USER SMTP_PASSWORD
  export MAIL_FROM='Practico <noreply@practico.test>'
  export NODE_EXTRA_CA_CERTS="$maildir/cert.pem"
fi

exec node scripts/server.mjs
