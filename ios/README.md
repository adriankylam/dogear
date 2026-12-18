# Dogear for iPhone

A SwiftUI app around Dogear's own web editor (the "middle path"):

- **Native:** linking the device (scan the QR code from Settings › iPhone and iPad on the web),
  the page list (favourites, recent, the page tree, find), quick capture (New note), New task
  (same words as the web: "tomorrow 5pm", "#Project", "p1"), unlinking.
  The device key is kept in the Keychain (this device only).
- **Settings** (`SettingsView.swift`, `Prefs.swift`): appearance (match iPhone, light, dark), the
  screen to open to (page list, Today, Inbox, last page), task reminders on or off with a test
  reminder, a Face ID or passcode lock (straight away up to after 1 hour), clearing the offline
  copy, and a link to the editor's own settings. Kept in UserDefaults on the device.
- **Home Screen quick actions** (press and hold the icon): New note, Add a task, Today. Declared in
  `project.yml` (`UIApplicationShortcutItems`), handled by `SceneDelegate` in `Prefs.swift`.
- **Web editor:** the page editor and databases are the web app from `public/`, bundled into the
  app and served from `dogear-app://localhost`. It keeps its offline copy and sync exactly as on
  the web. Its `/api/v1/*` calls go through the app (`WebAssets` in `WebHost.swift`) to
  `/api/app/v1/*` on the server with the device key added, so the page never sees the key.
- **Shared style:** `/shared/mini.css` is fetched live from adrianlam.com like on the web, with the
  last copy kept for offline use.

- **Widget** (`DogearWidget/`): "My tasks" for the Home Screen (small, medium, large) and the Lock
  Screen: what's due today and overdue, with a tick box per task (runs in the widget through the
  tasks API, `WidgetIntent.swift`). Tapping it opens the task list (`dogear://tasks`).
- **Next train widget** (`DogearWidget/TrainWeather.swift`, owner only): the next trains from home
  to the city (adrianlam.com's departures board, same stops as Home) and the Fairfield weather now,
  from `GET /api/app/v1/hub/widget`. Small, medium and Lock Screen sizes; it asks every 15 minutes
  and counts the minutes down by itself in between. Tapping it opens Home (`dogear://home`).
- **Share sheet** (`DogearShare/`): one "Dogear" button that sends a page to a **Task** (quick-add
  words, link in the notes), a **Note** (a page with the link, selected text as a quote and your
  note), **Paws** (Saved, read later; `PawsReader.save`) or **Scout** (a page in the wiki's Inbox
  book; `ScoutClip.clip`). Paws and Scout are owner only and go through `POST /api/app/v1/hub/share`.
  Safari's page title and selected text come from `Preprocess.js`. The last target is remembered.
- The app, widget and share sheet read the device key from one Keychain group
  (`<team>.com.adrianlam.dogear.shared`, entitlements in `project.yml`). The TestFlight job gives
  the unsigned archive those entitlements before the export signs it. If the group isn't there,
  the app keeps working and the extensions say to open Dogear.

Later: iPad layout, more native screens where they pay off.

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

To try it against your computer, run `node --import ./tests/cf-shim.mjs .github/serve.mjs` and link with a code made at
http://localhost:8787/#/settings (localhost codes are allowed over http for testing).

## TestFlight

`.github/workflows/ios.yml` job `testflight` signs and uploads every merge to `main` that
touches `ios/` or `public/` (or a manual run from the Actions tab), once these are set up.
Signing is Xcode's cloud-managed automatic signing through the API key, so no certificate or
profile is kept anywhere. The build number is the workflow run number.

1. **Bundle ID**: developer.apple.com › Certificates, Identifiers & Profiles › Identifiers › +
   › App IDs › App: description `Dogear`, Explicit bundle ID `com.adrianlam.dogear`. No extra
   capabilities are needed.
2. **App record**: App Store Connect › Apps › + › New App: iOS, name `Dogear` (if taken, e.g.
   `Dogear Notes`; the home screen still says Dogear), bundle ID `com.adrianlam.dogear`, SKU
   `dogear`, User Access: Full.
3. **API key**: App Store Connect › Users and Access › Integrations › App Store Connect API ›
   Team Keys › +: name `GitHub Dogear`, access **Admin** (cloud signing needs it). Download the
   `.p8` (only possible once) and note the **Key ID** and the **Issuer ID** above the list.
4. **Team ID**: developer.apple.com › Account › Membership details.
5. **Repo secrets** (github.com/adriankylam/dogear › Settings › Secrets and variables ›
   Actions): `APPLE_TEAM_ID`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, and `ASC_KEY_P8` = the whole
   text of the .p8 file, BEGIN and END lines included. Secrets never reach pull request runs.
6. **Testers**: App Store Connect › the app › TestFlight › Internal Testing › + group, add
   yourself; install the TestFlight app on the iPhone.

**New-build alerts (Howl).** After each upload, the `howl` job in `ios.yml` asks App Store
Connect every 30 s until the build can be installed from TestFlight (usually 5-15 minutes),
then sends one Howl alert with what changed since the last build and a link that opens
TestFlight. A failed build, upload or Apple processing sends a high-priority alert instead.
It needs one more repository secret, `HOWL_TOKEN` = a Howl app token (howl.adrianlam.com ›
Apps › New app, e.g. "TestFlight"); without it the job only logs. Script:
`.github/testflight-howl.mjs` (the same file in Dogear, Satchel and Pedigree).

## Siri and Shortcuts

`Dogear/TaskIntents.swift` adds two App Intents that work without opening the app (they use
`/api/app/v1/quick/*` with the device link):

- **Add a task**: "Hey Siri, add a task in Dogear", then say it ("Buy milk tomorrow 5pm #Home").
  In the Shortcuts app it takes text, so a shortcut set to *Show in Share Sheet* can turn shared
  text or a link into a task.
- **Today's tasks**: "Hey Siri, today in Dogear" reads out what's due today and overdue.

A Home Screen widget and a real share extension need an App Group shared with the app, which
needs signing set up at archive time (later).
