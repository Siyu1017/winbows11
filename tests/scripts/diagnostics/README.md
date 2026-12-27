# Winbows11 diagnostics

The BSOD and migration failure screens can download the session log. The existing `WinbowsDebugLog.export(filename)` API downloads the same data, and `WinbowsDebugLog.toNDJSON()` returns it as text for tests and tooling.

## Reading a log

The file keeps the version 2 NDJSON header and entry fields. Each item in `args` is still a JSON-encoded string. Parse the header separately, parse each subsequent line as JSON, then parse the individual arguments.

- The first row, `diagnostic-session`, records the running and locally installed Build IDs, version, mode, browser family and reported version, operating-system family, capability flags, current storage and startup state, and the retention counts. Browser user-agent strings, machine identifiers, and raw storage records are excluded.
- Each `boot-stage` records the stage name, completion or failure, and elapsed milliseconds. On BSOD, `system-crash` includes the original exception and the active stage. When a package exception reaches BSOD, `operationContext.operationId` points to its innermost package operation.
- Follow a package operation by `operationId` and use `parentOperationId` to trace it back to provisioning. Check the last stage, HTTP status, signature or integrity result, installation or rollback state, and terminal outcome. An installed package can have a successful verification operation with `valid: false` because the verification ran to completion and rejected its inputs.
- A `signature-result` can identify a missing signature, an unknown key ID, invalid Base64, a wrong decoded size, payload construction failure, key import failure, a verifier exception, or a cryptographic mismatch. Invalid or unsupported signature metadata can also be rejected in `parse-metadata`. For a cryptographic mismatch, compare the canonical payload SHA-256 and the selected public key's DER SPKI SHA-256 with those of the published release. Ed25519 alone cannot say whether the payload, signature, or signing key differs. Neither the signature bytes nor key material is exported.

The in-memory ring retains up to 1,500 events and 1 MiB of encoded event data, plus the export header and session row. Entries, individual values, nesting, and collections are bounded. Network progress and VFS calls are summarized at operation boundaries. WRT and process errors from arbitrary scripts use fixed messages and kernel frame coordinates because script exceptions can contain user data. Generic error text is filtered for common credential, URL, key, and path patterns. Arbitrary secrets embedded in free-form text cannot be identified reliably, so use structured fields for new events and review logs before sharing publicly.

## Private source maps

```powershell
npm run build:prod -- --private-source-maps
node tests/scripts/diagnostics/resolve-stack.mjs path/to/winbows-debug.log
```

The opt-in production build puts kernel and kernel-chunk maps in the ignored `logs/private-source-maps/<Build ID>/` directory. Maps omit embedded source text and webpack removes them from the public assets before emission. The bundles carry no source-map URL. Archive that directory privately together with the source revision used for the release. The resolver uses the running kernel's **Build ID**, and maps the original generated line and column offline. You can pass a separate map root as the second argument. [Webpack source map plugin](https://webpack.js.org/plugins/source-map-dev-tool-plugin/)

Only kernel bundles are mapped by this workflow. Page scripts, separately built WRT apps, and browser-internal frames need their own maps. The reported build `c46d6425d5e35890` cannot be mapped from a new build. Its original map or equivalent matching artifact is required.

## Validation

```powershell
node --test tests/scripts/diagnostics/serialization.test.mjs
node tests/scripts/diagnostics/run.mjs 'C:/Program Files/Google/Chrome/Application/chrome.exe'
```

The browser harness compiles a temporary frontend and minified kernel, serves the existing signed packages on localhost, and launches a fresh browser profile. It covers first boot on a new volume, reload with retained data, provisioning, simultaneous package failures, storage fallback, WRT privacy, ring retention, crash download, and mapping a generated frame to the original TypeScript source. On a fresh loopback origin it also runs the installer on the mounted SystemFS, checks for a single mount and no legacy database, and verifies startup in the same page. It also covers refusal, interruption, retries after network and IndexedDB failures, Continue after a mismatched Build ID, bypass, and ROM startup with simulated offline and failed kernel requests. The second argument can override the default export directory `logs/diagnostics-examples`.

## Remaining limitations and findings

- The log lives in the current page session. A reload or browser termination discards it. A failure before the kernel executes, including failures in the landing page, cannot reach this logger.
- IndexedDB can remain blocked by another tab. The log records a blocked event, but the existing open request still waits for the browser to unblock it.
- Explorer startup waits on a separate readiness promise. A WRT failure before Explorer signals readiness can leave startup waiting. The WRT failure and active stage now appear in the session log.
- Legacy migration can skip individual failed file copies and proceed with deleting the legacy database. This change records skipped and failed copy counts and makes migration failures exportable. The migration and deletion policy is unchanged.
- Package installation previously surfaced a rollback exception in place of the original install exception if both failed. Both errors now survive in an `AggregateError` and the log marks the failed rollback. Boot image loading now handles the asynchronous rejection. Critical resource restoration keeps the original cause even if writing recovery state fails.
- The signing payload sorts file names with the runtime's default collation. That can produce different payloads for some non-ASCII names across locales. The nine bundled signed packages produced identical payload hashes across the nine locales checked, so this investigation does not connect collation to the reported crash. Display fields such as the description are outside the direct signature payload and are checked against the archive manifest after download.
- The existing VFS path test for opening an invalid Windows filename fails in both the original and updated code. `fs.open()` rejects immediately with a volume-qualified `EINVAL`, while the test expects to open a handle and see the rejection on its first write.
