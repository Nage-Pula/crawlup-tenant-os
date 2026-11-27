#!/bin/sh
# Installed to /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh (mode 755). Runs after every successful renewal.
set -e
nginx -t
systemctl reload nginx
