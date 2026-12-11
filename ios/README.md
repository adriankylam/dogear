# Dogear for iPhone

A SwiftUI app around Dogear's own web editor (the "middle path"):

- **Native:** linking the device (scan the QR code from Settings › iPhone and iPad on the web),
  the page list (favourites, recent, the page tree, find), quick capture (New note), unlinking.
  The device key is kept in the Keychain (this device only).
- **Web editor:** the page editor and databases are the web app from `public/`, bundled into the
  app and served from `dogear-app://localhost`. It keeps its offline copy and sync exactly as on
  the web. Its `/api/v1/*` calls go through the app (`WebAssets` in `WebHost.swift`) to
  `/api/app/v1/*` on the server with the device key added, so the page never sees the key.
- **Shared style:** `/shared/mini.css` is fetched live from adrianlam.com like on the web, with the
  last copy kept for offline use.

Later: Home Screen widget, share sheet extension, iPad layout, native screens where they pay off.

## Server side

- A device key is made in Settings on the web (`POST /api/v1/devices`, behind Cloudflare Access)
  and shown once as a QR code: `dogear://pair?server=…&token=dg1_…&name=…`. Only its SHA-256 hash
  is stored. Removing the device in Settings signs it out at once.
- Cloudflare Access needs a **Bypass** policy for the path `/api/app/*` (the device key is the
  sign-in there; the Worker checks it on every request).

## Building

GitHub Actions builds the app and runs its tests on an iPhone simulator for every change to
`ios/` or `public/` (`.github/workflows/ios.yml`, free macOS minutes because the repo is public).
On a Mac:

```sh
brew install xcodegen
ios/scripts/bundle-web.sh       # copies public/ into ios/Web
cd ios && xcodegen generate && open Dogear.xcodeproj
```

To try it against your computer, run `node .github/serve.mjs` and link with a code made at
http://localhost:8787/#/settings (localhost codes are allowed over http for testing).

## TestFlight (once the Apple Developer account is ready)

1. In App Store Connect, add an app with the bundle ID `com.adrianlam.dogear`.
2. Make an App Store Connect API key (Users and Access › Integrations, role App Manager).
3. Add repo secrets: `APPLE_TEAM_ID`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` (the key file's text).
4. A signing and upload job gets added to the workflow then (automatic signing with the API key).
