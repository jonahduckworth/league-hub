#!/bin/sh
set -eu

if [ ! -f "$FIREBASE_PLIST_PATH" ]; then
  echo "error: Missing Firebase configuration for $PRODUCT_BUNDLE_IDENTIFIER at $FIREBASE_PLIST_PATH" >&2
  exit 1
fi

bundle_id=$(/usr/libexec/PlistBuddy -c 'Print :BUNDLE_ID' "$FIREBASE_PLIST_PATH")
if [ "$bundle_id" != "$PRODUCT_BUNDLE_IDENTIFIER" ]; then
  echo "error: Firebase plist does not match $PRODUCT_BUNDLE_IDENTIFIER" >&2
  exit 1
fi

destination="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
mkdir -p "$destination"
cp "$FIREBASE_PLIST_PATH" "$destination/GoogleService-Info.plist"
