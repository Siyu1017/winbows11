# WRT

WRT ( Winbows Node.js-like Runtime ) is where apps run on Winbows11. It provides the following APIs.

## Constructor

...

## Context APIs

### Built-in APIs

- `fs`
- `path`
- `process`
- `__dirname`
- `__filename`
- `requireAsync`
- `module`
- `exports`
- `runtimeId`
- `Localization`

### System APIs

- `ShellInstance`
- `WApplication`
- `appRegistry`
- `commmandRegistry`
- `System.language`

## Localizing a WRT package

Add an optional `locales` map to the existing version 1 package manifest. Locale
tags are canonical BCP 47 tags, and file names are relative to the package root.
Use forward slashes and omit any leading `./`.
Every localized package provides an `en-US` dictionary. Other languages can
provide a subset of the keys.

```json
{
  "locales": {
    "en-US": "locales/en-US.json",
    "zh-TW": "locales/zh-TW.json"
  }
}
```

Each resource is a flat UTF-8 JSON object. Group messages with dotted keys and
use `{{name}}` for parameters. For example, in `locales/en-US.json`:

```json
{
  "welcome.heading": "Welcome, {{name}}!",
  "welcome.files": "Files: {{count}}"
}
```

And in `locales/zh-TW.json`:

```json
{
  "welcome.heading": "歡迎，{{name}}！"
}
```

```js
function renderLabels() {
    heading.textContent = Localization.t("welcome.heading", { name: "Sam" });
    const count = new Intl.NumberFormat(Localization.locale).format(files.length);
    summary.textContent = Localization.t("welcome.files", { count });
}

renderLabels();
const unsubscribe = Localization.onChange(renderLabels);
// Call unsubscribe when this view is removed. WRT also cleans up on runtime exit.
```

`Localization.locale` returns the active UI locale. WRT loads the matched
dictionary and the English fallback before running localized package code.
`Localization.t(key, params?, fallback?)` tries the matched dictionary, English,
the optional inline fallback, and finally the key. Missing parameter values
leave their `{{placeholder}}` intact. Treat translated strings as plain text by
assigning `textContent` or a text attribute, including inside a BrowserWindow.

`Localization.onChange(callback)` receives the locale once matching resources
are ready. It also runs if a committed package update changes the active
dictionary. The same view can update its labels while keeping its state and
input. The runtime releases subscriptions on exit. A child view such as a tab
can unsubscribe earlier when it closes.

Translation keys are scoped to the current package and resolved through its
verified PackageReader. The package builder includes the dictionaries in the
archive and signs the optional locale map when signing the package. If a
package is removed, its open windows fall back to any inline strings while
they remain open. Existing packages and standalone WRT scripts can continue
to run and can use `Localization.locale` for native `Intl` formatting.

`System.language.locale` and `System.language.supportedLocales` describe the
system-wide language. Settings uses `System.language.preference` and
`System.language.setLocale(tag)` to read or change the explicit preference.
Calling `setLocale(null)` returns to browser detection.

### Adding a language to Winbows11

1. Copy the English dictionary under `public/Winbows/System/Locales` to a JSON
   file named for the new canonical locale. Keep the keys and placeholders in
   sync, and translate the values. The kernel bundler discovers the files and
   includes them for offline startup. Settings lists the new language
   automatically.
2. Add the same locale to each package you translate and declare its resource
   in that package's manifest. The language can be added to a package
   independently. An omitted key uses that package's English dictionary.
3. Build packages with `npm run packages:build-app -- <package-name>`. If the
   package contains an `app/rollup.config.js`, run its Rollup build first.
   Build the kernel with `npm run build`.
4. Run `node --test tests/scripts/i18n/localization.test.mjs` and
   `node tests/scripts/i18n/run.mjs <Chromium executable>` with the rebuilt system
   packages available under `public/packages`.
   After the production build, add `--production` to smoke-test the emitted
   pages and kernel in the browser.

Keep package identifiers, paths, commands, environment variables and user
content unchanged. Localize display labels separately from values used for
navigation and commands.

## HTML renderer windows

`WApplication.BrowserWindow.load()` accepts either a WRT script or a local `.html` file.
Use `loadFile()` as an Electron-compatible alias. HTML is rendered directly in the
BrowserWindow Shadow DOM; it does not create an iframe. Inline scripts and local script
files are evaluated by the window's WRT, so they receive the same WRT APIs as a normal
window script.

```js
const window = new WApplication.BrowserWindow({ title: 'My app' });
await window.loadFile('./index.html');
```

External script URLs run in the page context and are loaded before local renderer
scripts; they do not receive WRT API injection.

HTML resources may use a relative path or an IDBFS path such as
`C:/Program Files/My app/assets/logo.png`. WRT resolves these resources to blob URLs
before rendering, including `src`, `href`, and CSS `url(...)` references.
