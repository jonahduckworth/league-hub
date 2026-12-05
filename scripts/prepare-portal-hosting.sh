#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  hsl) brand=hsl; name='HSL Portal' ;;
  fsl) brand=fsl; name='FSL Portal' ;;
  *) printf 'Usage: %s hsl|fsl\n' "$0" >&2; exit 64 ;;
esac

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fingerprint="${PORTAL_PLAY_SIGNING_SHA256:-}"
if [[ -n "$fingerprint" && ! "$fingerprint" =~ ^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$ ]]; then
  printf 'PORTAL_PLAY_SIGNING_SHA256 must be the colon-delimited Play app signing certificate fingerprint.\n' >&2
  exit 64
fi

NEXT_PUBLIC_PORTAL_BRAND="$brand" \
NEXT_PUBLIC_PORTAL_ORG_ID="silent-ice-$brand" \
NEXT_PUBLIC_ADMIN_DEMO_MODE=false \
  npm --prefix apps/admin run build -- --webpack

output="apps/admin/.portal-hosting/$brand"
test -s apps/admin/out/index.html
test ! -L "$output"
mkdir -p apps/admin/.portal-hosting
rm -rf -- "$output"
mv apps/admin/out "$output"
mkdir -p "$output/.well-known"
jq -n --arg appId "8TT87YYP54.ca.jdbuilds.leaguehub.$brand" '
  {applinks:{details:[{appIDs:[$appId],components:[{"/":"/app/announcements/*"}]}]}}
' > "$output/.well-known/apple-app-site-association"

if [[ -n "$fingerprint" ]]; then
  jq -n --arg package "com.leaguehub.league_hub.$brand" --arg fingerprint "$fingerprint" '
    [{relation:["delegate_permission/common.handle_all_urls"],
      target:{namespace:"android_app",package_name:$package,sha256_cert_fingerprints:[$fingerprint]}}]
  ' > "$output/.well-known/assetlinks.json"
else
  printf '[]\n' > "$output/.well-known/assetlinks.json"
fi

cat > "$output/open-app.html" <<HTML
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>$name</title>
  <style>
    body { margin: 0; background: #f6f7f9; color: #101820; font: 1rem/1.6 system-ui, sans-serif; }
    main { max-width: 32rem; margin: 10vh auto; padding: 2rem; }
    img { width: 4.5rem; height: 4.5rem; border-radius: .8rem; }
    a { color: #88182e; }
  </style>
</head>
<body>
  <main>
    <img src="/portal-$brand.png" alt="" width="72" height="72">
    <h1>Open $name</h1>
    <p>Open the announcement from the $name app. If you need help installing it, use your league’s onboarding instructions.</p>
    <p><a id="open-league-hub" hidden>Open in League Hub</a></p>
    <p><a href="/">Go to the admin portal</a> · <a href="https://leaguehub.ca/support">Get support</a></p>
  </main>
  <script>
    const path = /^\/app\/announcements\/([^/]+)\/?$/.exec(window.location.pathname);
    if (path) {
      const link = document.getElementById('open-league-hub');
      link.href = 'https://leaguehub.ca/app/announcements/' + path[1];
      link.hidden = false;
    }
  </script>
</body>
</html>
HTML

printf 'Prepared %s for Hosting target %s-portal.\n' "$output" "$brand"
