#!/bin/sh
set -eu
case "${PCM_DOMAIN:-}" in
  ""|*[!a-zA-Z0-9.-]*) echo "PCM_DOMAIN must contain a DNS hostname" >&2; exit 1;;
esac
test -r /etc/nginx/tls/fullchain.pem && test -r /etc/nginx/tls/privkey.pem || {
  echo "Mount readable TLS fullchain.pem and privkey.pem in /etc/nginx/tls" >&2; exit 1;
}
mkdir -p /tmp/nginxconf
envsubst '${PCM_DOMAIN}' < /etc/nginx/templates/site.conf.template > /tmp/nginxconf/site.conf
nginx -t
exec nginx -g 'daemon off;'
