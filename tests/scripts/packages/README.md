# Package signing regression tests

Run the Node.js tests and the browser regression from the repository root.

```powershell
node --test tests/scripts/packages/signing.test.mjs
node tests/scripts/packages/run.mjs
```

The tests cover release metadata, archive and file integrity, signing and verification, and the actual package builder. The browser runner finds Chrome or Edge on Windows, or accepts an explicit Chromium browser executable path as its first argument. It uses real locale overrides, tests native Ed25519 and the noble fallback, and verifies installation and receipt preservation using the persistent IndexedDB driver in a disposable profile. New fixture signatures use temporary Ed25519 keys.

## Testing unreleased localized packages

The i18n and User Profile browser runners build the current package sources with disposable system and catalog keys. They authenticate and verify the candidate artifacts, then use the matching test-only public keys in their temporary Kernel bundles. The official catalog and local release history are left intact. Run these checks from the repository root after a Kernel build.

```powershell
node tests/scripts/i18n/run.mjs <Chromium executable>
node tests/scripts/i18n/run.mjs <Chromium executable> --production
node tests/scripts/user-profile/run.mjs <Chromium executable>
node tests/scripts/user-profile/run.mjs <Chromium executable> --audit
```

## Signing payload format and migration

- All signed packages must explicitly declare `signature.payloadVersion: 2`. The signed UTF-8 payload starts with `winbows-package-v2`. File paths, commands and protocols are sorted lexicographically by their original UTF-16 code units, independent of file-table enumeration order, locale, case folding and Unicode normalization.
- Missing, explicit version 1 and unknown payload versions are rejected. The existing policy for unsigned application packages is unchanged.
- Installed receipts contain the original signed metadata. Package access and execution require version 2 verification. Pre-boot migration detects structurally recognizable legacy official system receipts without authenticating their old signatures.
- After confirmation, migration journals the package names, downloads official signed version 2 replacements, and verifies and stages every pending archive before replacing any original package. Each package's original files and receipt are copied and checked before replacement. They are retained under `C:/Winbows/System/Packages/signing-v2-migration/` along with the staged archive and migration plan.
- The journal supports forward recovery after interruption, including incomplete file installation and receipt writes. A completed package is skipped only when its installed version 2 receipt and file contents verify. The awaiting-boot marker is written after package verification. Successful kernel and desktop initialization permits a separate durable finalization marker and idempotent cleanup of the finalized batch.
- Winbows11 supports operation in one browser tab. Multiple simultaneous tabs are unsupported and may cause conflicting filesystem or package operations and data loss. Startup, migration and provisioning share their pending operations within the runtime, and destructive package operations are serialized. IndexedDB transactions retain their individual atomicity.
- Normal installations and removals stage changes and persist verified backups of the package, receipt and registry under `C:/Winbows/System/Packages/installation-journal/`. Startup recovers an incomplete operation before migration and provisioning. The browser regressions reload the same tab at durable operation boundaries, repeat rapid reloads, terminate and restart the browser, exercise recovery retries and check that duplicate calls share their pending operation. Temporary storage retries in place. The shared migration dialog retains confirmation, progress, retry and debug log export. Only safely unavailable optional legacy packages may be deferred.
- StorageManager estimates are advisory. The migration estimates archive, backup, installation and metadata requirements before staging and checks again before destructive replacement. Actual quota failures are recoverable through the persisted journal; users should free space without clearing Winbows site data.

## Official catalog release signing

The catalog uses a separate Ed25519 key and signs a fixed UTF-8 JSON array containing its schema, key ID, release sequence, generation timestamp and sorted release tuples (name, version, metadata URL, archive hash and authorized archive URL). The official public key is pinned in `src/shared/packages/catalog-key.js`. Keep `keys/winbows-catalog-private.pem` securely backed up outside Git. Custom development uses `npm run keys:generate` and `npm run packages:bootstrap` with source public keys and private key paths described in [RELEASE.md](../../../RELEASE.md).

The shared `isSystemPackage()` classifier accepts valid identities in the exact `Microhard.Winbows.` namespace. Official installation additionally requires an authenticated catalog entry and an official package signature. Release verification checks the complete catalog against the package index and requires the three boot-critical packages. The regressions exercise namespace boundaries, a newly introduced identity, missing catalog authorization and unsigned system metadata.

Package metadata, archive, migration preflight and catalog downloads follow normal Fetch redirects. The signed catalog retains its original URL strings and authorizes the official archive locator together with the package identity, release version and archive hash. Relative catalog, Store and application archive locators resolve against the corresponding final response URL. Migration journals retain the signed catalog and its response URL so recovery can verify the original signature and resolve relative locators. Browser regressions exercise redirects, alternate metadata paths, relative URLs, CDN locators, signature and archive verification, HTTP error handling and cancellation.

Development builds produce candidate packages without changing the signed official catalog. The local official release workflow validates persistent release history and allocates a sequence only for changed official catalog entries:

```powershell
npm run types:generate-vscode
npm run packages:release
```

An unchanged catalog retains its sequence and signature. Changed official entries require the dedicated private key and receive exactly one additional sequence, including intentional package downgrades. Back up the authoritative local release history alongside the signing keys. The full workflow, initialization, recovery and deploy-only procedure are documented in [RELEASE.md](../../../RELEASE.md). `MIN_SYSTEM_CATALOG_SEQUENCE` is a developer-controlled minimum and is raised manually only when older signed catalogs must be rejected.

Run the additional release regressions from the repository root with `node --test tests/scripts/release/release.test.mjs`.

Runtime verifies the catalog schema, pinned public key signature and minimum sequence. A previously accepted higher sequence or package version does not prevent a deliberate deployment rollback. Legacy `winbows_package_catalog` storage is ignored. Authenticated release objects remain frozen and are identified within the runtime for official package authorization.

Startup provisioning converges installed system packages to the signed catalog's exact version and archive hash, including upgrades, downgrades, repairs and same-version replacements. Removed optional packages remain removed. A failed replacement can retain a freshly verified previous installation, while a failed installation rollback requires recovery. Store update checks for ordinary applications remain user-initiated. Regressions exercise these policies, minimum sequences, obsolete trust storage and boot recovery with disposable browser profiles.

The original Command Prompt and Edge metadata fixtures from the `v1.1.0` and `v1.1.1` Git tags test rejection, detection and receipt preservation. The browser suite also covers deliberately failed downloads, signature checks, archive hashes, extraction, interrupted installation and receipt persistence, restart recovery, missing and corrupt receipts, retained v2 installations, repeat provisioning, VSCode data and ProgramData preservation. The malformed archive is signed with a temporary key trusted only in the test bundle.

## Managed WRT execution

The browser suite also installs isolated signed system and unsigned application fixtures in its disposable VFS. It covers normal package and file launches, verified direct construction, default and package module loaders, child processes, HTML window scripts, modified and missing files, modified receipts, path aliases, and cross-package import rejection. User scripts, development scripts and generated system sources are exercised before Package Manager registration.

Run the separate WRT stdio and full-boot regression from the repository root with `node tests/scripts/wrt-stdio/run.mjs <Chromium executable>`.
