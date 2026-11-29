#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  hsl|fsl) brand="$1" ;;
  *) printf 'Usage: %s hsl|fsl\n' "$0" >&2; exit 64 ;;
esac

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
project=jdb-league-hub
android_package="com.leaguehub.league_hub.$brand"
ios_bundle="ca.jdbuilds.leaguehub.$brand"
apps="$(firebase apps:list --project "$project" --json)"
android_app="$(jq -er --arg namespace "$android_package" '
  [.result[] | select(.platform == "ANDROID" and .namespace == $namespace)]
  | if length == 1 then .[0].appId else error("Expected exactly one matching Android app") end
' <<< "$apps")"
ios_app="$(jq -er --arg namespace "$ios_bundle" '
  [.result[] | select(.platform == "IOS" and .namespace == $namespace)]
  | if length == 1 then .[0].appId else error("Expected exactly one matching iOS app") end
' <<< "$apps")"

scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
firebase apps:sdkconfig android "$android_app" --project "$project" --out "$scratch/google-services.json" >/dev/null
firebase apps:sdkconfig ios "$ios_app" --project "$project" --out "$scratch/GoogleService-Info.plist" >/dev/null

jq -e --arg project "$project" --arg package "$android_package" --arg id "$android_app" '
  .project_info.project_id == $project and
  any(.client[]; .client_info.android_client_info.package_name == $package and .client_info.mobilesdk_app_id == $id)
' "$scratch/google-services.json" >/dev/null
plist="$scratch/GoogleService-Info.plist"
test "$(plutil -extract PROJECT_ID raw -o - "$plist")" = "$project"
test "$(plutil -extract BUNDLE_ID raw -o - "$plist")" = "$ios_bundle"
test "$(plutil -extract GOOGLE_APP_ID raw -o - "$plist")" = "$ios_app"

android_dir="android/app/src/$brand"
ios_dir="ios/Runner/Firebase/$brand"
mkdir -p "$android_dir" "$ios_dir"
install -m 600 "$scratch/google-services.json" "$android_dir/google-services.json"
install -m 600 "$plist" "$ios_dir/GoogleService-Info.plist"
printf 'Verified Firebase SDK configuration for %s (%s and %s).\n' "$brand" "$android_package" "$ios_bundle"
