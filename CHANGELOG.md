# Changelog

All notable changes to this project will be documented in this file.

## Unreleased

## v1.2.1 (2026-12-31)

### Fixed

- Fixed an issue where WRT CLI scripts launched from File Explorer incorrectly used the kernel's working directory instead of the script's directory.
- Fixed relative filesystem paths resolving against the previous working directory immediately after calling `process.chdir()`.
- Fixed inconsistent environment variable inheritance during asynchronous WRT process initialization.
- Ensured environment variables are captured at launch time when creating WRT processes, spawning child processes, or loading applications through `BrowserWindow.load()`.

## v1.2.0 (2026-12-29)

This release brings together the changes from [v1.2.0-beta.1](#v120-beta1-2026-12-18) through [v1.2.0-rc.2](#v120-rc2-2026-12-29).

### Added

- Added English and Traditional Chinese display languages for the desktop, installer, and bundled apps. Settings > Time & Language lets users follow the browser language or save a preference and update supported interfaces live
- Added `System.language` and package-scoped `Localization` APIs for WRT apps. Packages can declare translation dictionaries in the optional `locales` manifest field, use English fallback, and respond to language changes
- Added account and Known Folder APIs for the system and WRT processes, with stable account IDs, separate login and display names, and configurable profile paths. Apps can use `System.user`, `System.knownFolders`, and the corresponding process properties
- Added Winbows Update to Settings to check for new builds, check for missing system resources offline, and reinstall all resources. WRT apps can check resource presence and file types with `System.storage.checkSystemResources()`
- Added a File Explorer command bar with a More menu for smaller windows. Users can create folders and text files, rename items inline, and cut, copy, paste, or delete selections ([#18](https://github.com/Siyu1017/winbows11/issues/18))
- Added a shared file clipboard across File Explorer tabs and windows, with transfer progress and a conflict dialog showing the source, destination, and item. Users can replace files, merge folders, skip items, or keep both ([#18](https://github.com/Siyu1017/winbows11/issues/18))
- File Explorer can now replace files when moving them and recursively merge non-empty folders when copying or moving. Merges keep destination-only items and continue past conflicts between files and folders ([#18](https://github.com/Siyu1017/winbows11/issues/18))
- Added per-tab sorting, file type filters, four views, and a resizable Details pane in File Explorer ([#18](https://github.com/Siyu1017/winbows11/issues/18))
- Opening a `.wbsf` file in File Explorer now runs its non-empty lines as Shell commands
- Added a 1% Low FPS metric to the Developer Tools Performance Monitor based on a rolling five-second frame-time window
- Added a filesystem mount summary to the Debug Log with directory and inode counts, repair results, metadata processing time, and IndexedDB request counts and timings. Kernel build and version information now appears at the info level
- Added a `zip-folder.wrt` SDK example for creating ZIP archives from folders
- Added `npm run keys:generate` to create separate Ed25519 key pairs for system packages and the catalog, with confirmation before replacing existing keys
- Added `npm run packages:bootstrap` for forks to build, sign, and verify packages with their own keys. Developers can rebuild a single package from the last verified snapshot
- Added `npm run packages:build-app -- --local` to update all local packages in one verified batch for Store testing. Specify a package name for a single update or watch mode. Local updates keep the catalog sequence and release history intact

### Changed

- Changed the default Admin profile directory from `C:/User` to `C:/Users/Admin`. The desktop, File Explorer, bundled apps, installer, and SDK examples now use Known Folders. The lock screen, Start menu, and Settings show the current account information
- Startup now migrates legacy profile data to the configured directory and retains the originals. Migration resumes from checkpoints, preserves conflicting files and their name mappings, and verifies source and destination revisions before completion. Later legacy imports can reopen migration, and interrupted copies can resume without overwriting unrelated files
- Legacy filesystem conversion now verifies imported files across the volume, preserves conflicts, and archives the source store before clearing legacy caches
- Full resource installation now runs during startup and continues to the desktop without reloading. It preserves existing profile files and offers Retry or Continue on failure. The installer records the new Build ID only after a successful full installation
- Package signatures still require signing payload version 2. When present, `locales` is now part of the signed payload. Packages declaring this field must be signed with the updated tools
- Signing, build verification, and the runtime now use the same source-defined public keys for each checkout. Official releases verify both keys against the official pins
- `fs.rename()` now accepts an optional `{ overwrite: false }` to reject an existing destination with `EEXIST`. Overwriting remains the default. File Explorer uses the new option for inline rename and moves without replacement
- New directory hard links are no longer allowed. File hard links remain supported
- Enabled WRT console output by default in production builds
- Standardized the lock screen clock on a 12-hour `h:mm` format and the taskbar style Beta badge across display languages
- Replaced the external Developer Tools submodule with a local TypeScript library. Developer Tools, WRT console windows, and the Debug Log Parser now share Winbows Console and Object Inspector
- Migrated Developer Tools, the Explorer shell, desktop, and taskbar to TypeScript and added declarations for WRT tasks and hardware manager events
- Moved automated checks under `tests/scripts/` and expanded IndexedDB and profile migration tests for concurrency, interrupted writes, schema compatibility, and recovery

### Improved

- The installation prompt now appears while the kernel downloads. Other online startups show a download message until the kernel is ready or the download fails
- Increased window resize hit areas, especially for touch input
- Unified selection in File Explorer and File Picker, including single-click selection, double-click opening, and multi-selection where supported. File sizes now use localized units and adaptive precision ([#18](https://github.com/Siyu1017/winbows11/issues/18))
- File Explorer now refreshes the active folder when files change, keeps valid selections and scroll position, and waits for inline renaming to finish ([#18](https://github.com/Siyu1017/winbows11/issues/18))
- Sped up This PC by calculating volume usage from metadata without reading file contents. Each reachable file counts once, even with multiple hard links
- Reduced style calculation during window startup by using the shared system icon atlas directly as a CSS mask. Desktop icons now load before display, and invalid icons generate Debug Log warnings
- Sped up filesystem checks at startup by reading sibling inodes in batches and avoiding redundant directory lookups. The VFS still checks the full reachable tree and commits repairs together
- Made VFS mutations transactional across IndexedDB connections so inode allocation, directory entries, file data, and metadata commit together or roll back on failure
- Renaming or moving items on the same volume now updates directory entries in one transaction, preserving inodes and hard links without copying file contents
- Reduced `fs.copyFile()` from three transactions to one so the destination check, source read, and destination write commit together or roll back on failure
- Updated Winbows Console to 1.5.0 with virtualized log and object rendering, lazy object inspection, and less layout work for large logs and object graphs
- Virtualized the Developer Tools Tasks table and prevented delayed icons from appearing on recycled rows. Unused object URLs are now released
- The Developer Tools Network timeline now updates only changed cells, preserving row order, text selection, and alternating colors when scrolling. Column headings, pending durations, and time units are now localized
- Official package releases now verify retained snapshots against release history independently of local changes in `public/packages/`. Interrupted local package activation can recover from backups

### Fixed

- Fixed a freeze during `shutdown` with Developer Tools open. The Terminal skips automatic restarts and WRT rejects new processes once shutdown begins, including launches still loading files or packages ([#26](https://github.com/Siyu1017/winbows11/issues/26))
- Fixed WRT child processes, Shell programs, and application windows losing their parent account or environment context
- Fixed hard link counts and recursive deletion so removing a folder preserves files still linked elsewhere
- Fixed concurrent writers replacing existing files during exclusive creation, exclusive open, and no-overwrite copies
- Prevented copying files or folders onto themselves, including through aliases, and copying folders into their own subtrees
- Fixed signing v1 to v2 migration so a missing release or a download or verification failure for an optional package no longer blocks other packages. Users can retry or defer remaining optional packages once required packages are verified and the remaining installations match their originals. Partially replaced packages must finish recovery before migration can be deferred
- Fixed startup, profile migration, temporary file creation, and File Explorer operations on HTTP connections where `crypto.randomUUID()` is unavailable. Desktop drops of URLs without a suggested filename now work when `crypto.subtle` is unavailable
- Fixed the Settings sidebar failing to scroll in Safari
- Fixed Console rendering when shown or resized, preserved scroll position and nested groups during updates, and corrected error stacks and object format specifiers
- Fixed the Developer Tools Network panel failing to update the first recorded request when its response arrives

### Removed

- Removed generated scripts, styles, HTML pages, build metadata, and package artifacts from Git tracking. A fresh checkout needs verified packages in `public/packages/` before building
- Removed the GitHub Pages deployment workflow

## v1.2.0-rc.2 (2026-12-29)

### Improved

- The installation prompt now appears while the kernel downloads, improving the startup experience on slow connections
- Added a startup loading message to provide feedback while the kernel downloads

## v1.2.0-rc.1 (2026-12-29)

### Improved

- Increased window resize hit areas for easier resizing, especially on touch devices

### Fixed

- Fixed an issue where the Settings sidebar could not scroll in Safari

## v1.2.0-beta.5 (2026-12-29)

### Added

- Added a File Explorer command bar that moves actions into More when space is limited. Users can create folders and text files, rename items inline, and cut, copy, paste, or delete selections ([#18](https://github.com/Siyu1017/winbows11/issues/18))
- Added a shared file clipboard across File Explorer tabs and windows, with transfer progress and conflict choices for copies and moves ([#18](https://github.com/Siyu1017/winbows11/issues/18))
- Added per-tab sorting, file type filters, four views, and a resizable Details pane in File Explorer ([#18](https://github.com/Siyu1017/winbows11/issues/18))
- File Explorer can now replace files when moving them and recursively merge non-empty folders when copying or moving. Merges keep destination-only items and continue past conflicts between files and folders ([#18](https://github.com/Siyu1017/winbows11/issues/18))

### Improved

- Unified selection in File Explorer and File Picker, including single-click selection, double-click opening, and multi-selection when allowed. File sizes now use localized byte units and adaptive precision ([#18](https://github.com/Siyu1017/winbows11/issues/18))
- File Explorer now refreshes the active folder when files change, preserves valid selections and scroll position, and waits for inline renaming to finish ([#18](https://github.com/Siyu1017/winbows11/issues/18))
- Sped up This PC by calculating volume usage from file metadata without loading file contents from IndexedDB. Each reachable file counts once, even with multiple hard links
- Reduced style calculation during window startup by applying the shared system icon atlas directly as a CSS mask
- Renaming or moving items on the same volume now updates directory entries in one transaction, preserving inodes without copying file contents. Inline rename and moves without replacement reject conflicting names at the time of the operation
- Updated the File Explorer conflict dialog to show the source, destination, and conflicting item, with separate actions for files and folders ([#18](https://github.com/Siyu1017/winbows11/issues/18))

### Fixed

- Fixed a freeze during `shutdown` with DevTool open. The Terminal now skips automatic restarts during shutdown, and WRT rejects new processes once shutdown begins, including launches still loading files or packages ([#26](https://github.com/Siyu1017/winbows11/issues/26))
- Fixed hard link counts and recursive deletion so removing a folder preserves files still linked elsewhere. New directory hard links are now rejected
- Reduced `fs.copyFile()` from three transactions to one. The destination check, source read, and destination write now commit together or roll back on failure
- Prevented copying files or folders onto themselves, including through aliases, and copying folders into their own subtrees
- Fixed signing v1 to v2 migration so a missing release or a download or verification failure for an optional package no longer blocks other packages from migrating
- Prevented users from deferring migration when an interrupted installation left a package partially replaced, even if its old receipt was still present
- Fixed startup, profile migration, temporary file creation, and File Explorer operations on HTTP connections where `crypto.randomUUID()` is unavailable
- Fixed desktop drops of URLs without a suggested filename on HTTP connections where `crypto.subtle` is unavailable

## v1.2.0-beta.4 (2026-12-27)

### Added

- Added `packages:build-app -- --local` to update all local packages in one verified batch for Store testing. Specify a package name to update just that package or use watch mode. Local catalog signing keeps the existing sequence
- Added Winbows Update to Settings with runtime update checks, an offline system resource presence check, and full resource reinstallation
- Added a filesystem mount summary to the Debug Log with directory and inode counts, repair results, metadata processing time, and IndexedDB request counts and timings

### Changed

- Official package releases now verify their recorded snapshot and use release history independently of local changes in `public/packages/`
- Moved full resource installation into startup. Winbows11 now writes resources directly to the mounted system filesystem and continues to the desktop without reloading
- Added Retry and Continue after installation errors. Only a successful full installation records the new Build ID

### Improved

- Sped up filesystem checks at startup by reading sibling inodes in batches of up to 32 and avoiding redundant directory table lookups. The VFS still validates the full reachable directory tree and commits repairs in a single transaction

## v1.2.0-beta.3 (2026-12-26)

### Added

- Added `npm run keys:generate` to create separate Ed25519 key pairs for system packages and the catalog, with explicit confirmation before replacing existing keys
- Added `npm run packages:bootstrap` so forks can build, sign, and verify local packages with their own keys. Developers can rebuild a single package using the last verified snapshot

### Changed

- Simplified signing configuration to use one trust root per checkout. Signing, build verification, and the runtime use the same source-defined public keys, and official releases check both keys against the official pins
- Removed generated scripts, styles, HTML pages, build metadata, and package artifacts from Git tracking
- Removed the GitHub Pages deployment workflow

### Improved

- Strengthened release history checks against retained package snapshots and the latest ready release, and added recovery for interrupted local package activation
- Kept virtualized rows in data order and preserved text selection in the Developer Tools Network timeline by updating only changed cells. Alternating row colors now follow the full request list
- Virtualized the Developer Tools Tasks table and prevented delayed icon loads from updating recycled rows. Unused object URLs are now released

## v1.2.0-beta.2 (2026-12-20)

### Added

- Added centralized user account and Known Folder APIs for the system and WRT processes, with stable account IDs, configurable profile directories, and separate login and display names
- Added versioned startup migration from `C:/User` to the configured profile, with resumable checkpoints, persistent conflict mappings, metadata preservation where possible, and verified completion records. Original legacy data is retained
- Added a 1% Low FPS metric to the Developer Tools Performance Monitor based on a rolling five-second frame-time window
- Added persistent IndexedDB and User Profile regression coverage for multi-instance concurrency, interrupted operations, conflict recovery, schema compatibility, and migration consistency

### Changed

- Replaced the external Developer Tools submodule with a local TypeScript component library containing Winbows Console and Object Inspector. Developer Tools, WRT console windows, and the Debug Log Parser now share the bundled Console component
- Migrated the Developer Tools entry point and panels to TypeScript and added type declarations for WRT tasks and hardware manager events
- Enabled WRT console output by default in both development and production builds
- Standardized the taskbar style Beta badge across display languages
- Migrated the Explorer shell, desktop, and taskbar to TypeScript with shared types
- Changed the default Admin profile directory to `C:/Users/Admin` and resolved user-specific paths through Known Folders across the desktop, File Explorer, bundled apps, installer, and SDK examples
- Updated the lock screen, Start menu, and Settings to display account information from the current user profile
- Moved system localization dictionaries into the source tree for bundled kernel and installer localization
- Consolidated automated verification scripts under `tests/scripts/` and documented the repository test placement convention

### Improved

- Updated Winbows Console to 1.5.0 with virtualized log and object rendering, lazy object inspection, and reduced DOM and layout work when displaying large logs and object graphs
- Localized Network panel column headings, pending duration labels, and duration units in English and Traditional Chinese
- Preloaded desktop item icons before displaying them and added debug log warnings for invalid icons. Kernel build and version information is now logged at the info level
- Made VFS operations transactional across IndexedDB connections, with atomic inode allocation, directory updates, file content and metadata persistence, and rollback of interrupted mutations
- Hardened user profile migration with source and destination revision checks at completion, durable destination ownership, safe timestamp recovery, and legacy import receipts that reopen migrations when additional source data arrives
- Updated legacy filesystem conversion to verify and preserve conflicting files throughout the volume, archive the source store after verification, and invalidate legacy caches after confirmed archival

### Fixed

- Fixed Console rendering when it becomes visible or is resized, preserved scroll position and nested log groups during updates, and corrected error stack traces and object format specifiers
- Fixed the Network panel failing to update the first recorded request when its response arrives
- Fixed exclusive file creation, exclusive open, and no-overwrite copy operations allowing concurrent writers to replace existing data
- Fixed migration recovery handling of unsupported schemas, invalid completion records, unsafe paths, and backward clock adjustments
- Fixed WRT child processes, Shell programs, and application windows losing their parent account or environment context
- Fixed bundled profile resource installation targeting the legacy directory and replacing existing profile files

## v1.2.0-beta.1 (2026-12-18)

### Added

- Added English and Traditional Chinese display languages for the Winbows desktop, installer, and bundled apps
- Added a display language picker in Settings > Time & Language. Winbows follows the browser language by default, saves manual selections, and updates supported interfaces live
- Added a package-scoped WRT localization API and an optional `locales` manifest field. Packages can ship translation dictionaries with English fallback and react to language changes

### Changed

- Standardized the lock screen clock on a 12-hour `h:mm` format across display languages

## v1.1.3 (2026-12-29)

### Improved

- Added browser and environment information to kernel error reports to help diagnose browser-specific issues

## v1.1.2 (2026-12-22)

### Fixed

- Fixed system package signature verification failures caused by locale-dependent filename sorting. Signing payload version 2 is now required and uses deterministic UTF-16 code-unit ordering
- Made package archive and content ordering independent of the build locale and standardized ZIP file entry permissions and signature byte encoding across build and runtime verification
- Allow package metadata and archive downloads to follow normal HTTP redirects while retaining catalog authorization, signature verification and archive integrity checks
- Simplified package and catalog resource locators to support redirected catalogs, CDN paths and relative URLs resolved against the final response URL. Official archive downloads continue to use the authenticated catalog locator and verified content hashes
- Fixed startup reinstalling explicitly removed optional system packages and failing on unsuccessful updates when the previous installation remains verified. Failed installation recovery retains its journal and backups and offers an explicit retry

### Changed

- Official system packages installed with signing payload version 1 now migrate through verified version 2 reinstallation before normal boot. A persistent journal stages all replacements, preserves original package files and receipts, and resumes interrupted installations without touching VSCode user data or unrelated ProgramData content
- Extended the existing filesystem migration interface with per-package progress, retry, debug log export and recovery after refresh. Required package migrations cannot be deferred
- Simplified startup, package migration and provisioning coordination for single-tab operation. Persistent installation journals recover interrupted package and registry writes without lease timeouts
- Authenticated the official system package catalog with a dedicated Ed25519 release key, explicit release sequences, package identity validation and authorized archive destinations
- Simplified runtime catalog verification to a developer-controlled minimum release sequence, removing persisted catalog history checks to support intentional deployment rollbacks while retaining catalog and package signature verification
- Unified automatic system package provisioning around the exact official catalog version and archive hash, including upgrades, downgrades, repairs and same-version replacements. Ordinary application updates remain user-initiated through the Store
- Added migration storage estimates, exact backup retries, boot-validated finalization and resumable recovery cleanup. Recoverable startup failures now offer manual retry and debug log export
- Added an independent deterministic VSCode declaration bundler and a local official release pipeline with authenticated catalog history, verified package snapshots, Build ID and catalog metadata, release manifest and deploy-only Vercel preparation

## v1.1.1 (2026-12-18)

### Added

- Added build-specific private kernel source maps with the `--private-source-maps` production build option and an offline stack trace resolver
- Added debug log downloads for legacy filesystem migration failures and automated diagnostics coverage for startup, package failures, storage fallback, and crash reporting

### Improved

- Improved debug log serialization to preserve error names, messages, stacks, causes, nested errors, and custom properties, while handling circular values and bounding log retention
- Expanded debug logs with build and browser information, browser capabilities, storage and migration state, and boot stage outcomes and durations
- Added structured diagnostics for concurrent package operations, including metadata resolution, downloads, integrity and signature verification, installation, and rollback. Signature failures now report specific reasons and verification backend information
- Improved VFS and WRT diagnostics for storage initialization, filesystem recovery, runtime failures, and process exit hooks, with sensitive diagnostic values filtered from exports

### Fixed

- Fixed BSOD reports losing the original exception or displaying the crash handler's stack trace instead of the original stack
- Preserved installation and recovery errors when rollback or recovery reporting also fails, and handled boot image loading failures
- Fixed system information initialization when access to local storage is unavailable

## v1.1.0 (2026-12-15)

This release brings together the changes from v1.1.0-beta.1 through v1.1.0-rc.2.

### Added

- Added Microhard Store for browsing, installing, updating, uninstalling, and launching apps. The Store can open an app's installation folder and pin or unpin apps on the taskbar and Start menu
- Added signed application and system packages with Ed25519 verification against trusted keys. The application catalog resolves registered commands, URI protocols, and file associations
- Added taskbar personalization with Default and Floating styles, left or center alignment, and drag-and-drop app icon reordering. Taskbar pin order is saved across reloads
- Added Properties and Copy as path to File Explorer and desktop context menus, along with the WBLK binary shortcut format and APIs
- Added Command Prompt as a system app, FPS Meter as an installable app, and a Network panel in Developer Tools
- Added Shell pipelines, input and output redirection (`<`, `>`, `>>`, `2>`, and `2>>`), the `&` command separator, and `%NAME%` environment variable expansion
- Added local HTML and popup window support to `BrowserWindow`, including `BrowserWindow.loadFile()`
- Added GUI, CLI, and Rollup application templates, along with generated WRT declarations for the built-in VSCode editor

### Changed

- Replaced the legacy filesystem with a volume-aware virtual filesystem. The `C:` system volume exposes Node.js-like filesystem and `path` APIs, file handles, and filesystem events. Startup migrates files stored in the legacy format
- Reworked the Winbows Runtime around kernel-managed processes, package-scoped module loading, per-user environments, and process-local standard streams. WRT supports process IDs and signals, TTY streams, and `child_process.spawn()`, `exec()`, `execFile()`, and `fork()`
- Updated Command Prompt to run foreground programs through the shared Shell. Expanded built-in commands such as `dir`, `tree`, `find`, `findstr`, and `taskkill`, and added `/?` help
- Migrated bundled applications to signed packages. Startup installs default apps such as Edge and Info, restores File Explorer, Command Prompt, and Microhard Store if missing, and remembers when optional system apps were uninstalled
- Added a boot-time update check for Info, including rebuilt packages with the same version. If the update fails or times out, startup continues with the installed copy
- Consolidated the site and kernel builds under Webpack, moved deployable output to `public/`, and made package archives reproducible

### Improved

- Improved File Explorer tab reordering and drive-root display, and shared navigation, selection, and layout between File Explorer and File Picker. File Picker now shows selected item names in its footer
- Improved VFS filename validation, error reporting, integrity checks, and recovery. Concurrent appends are serialized to prevent lost writes
- Improved package installation and update reliability by checking downloads against the catalog, serializing operations per package, and rolling back on registry write failure
- Improved taskbar positioning, pinning, and transitions. Floating panels stay within the screen, and the taskbar resizes smoothly as unpinned apps open or close

### Fixed

- Fixed the default WRT user profile path to match the existing filesystem layout at `C:/User`
- Fixed Shell exit status propagation through pipelines and conditional commands, duplicate error output, and `taskkill /pid` process termination
- Fixed invalid desktop shortcut responses, font directory casing, and VSCode startup with malformed saved workspace state
- Fixed an issue that prevented Microhard Store from reopening after an update
- Fixed misplaced tab separators during and after tab reordering

### Removed

- Removed the legacy WRT runtime and standalone Command Prompt implementation after migrating bundled apps to the package runtime
- Replaced bundled Fluent icon fonts with the shared system icon atlas and `WinUI.createIcon`

## v1.1.0-rc.2 (2026-12-14)

### Changed

- Updated the README directory trees in all three languages to reflect the current `public/` layout

### Fixed

- Fixed the default user profile path to match the existing filesystem layout (`C:/User`)

## v1.1.0-rc.1 (2026-12-14)

### Changed

- Expanded the Info app's feature overview to cover taskbar styles and alignment, Microhard Store, File Explorer tabs, window management, and WRT tools

### Fixed

- Fixed tab separators appearing in the wrong places during and after tab reordering
- Fixed floating taskbar panel placement by centering both panels above their buttons and keeping them within the screen. The sidebar now slides up from the bottom
- Fixed floating taskbar stutter when opening or closing unpinned apps. The taskbar now expands and contracts smoothly with a single width update
- Fixed unwanted motion when switching between default and floating taskbar styles. The taskbar moves directly to its new position, and closed control panels stay off-screen

## v1.1.0-beta.9 (2026-12-13)

### Added

- Added boot-time updates for Info (`Microhard.Winbows.Info`), including same-version builds with a different archive hash. Startup continues with the installed copy if an update fails or its download times out

### Changed

- Enlarged and centered the Info window and added guidance on running WRT scripts and terminal commands safely

## v1.1.0-beta.8 (2026-12-13)

### Added

- Added update checks, uninstall, launch, and open-folder actions to Microhard Store
- Added taskbar and Start menu pinning and unpinning from the Store, with `System.store` and `System.pins` APIs for WRT apps
- Added boot-time installation for a configured list of packages. Edge and Info are included by default
- Added a generated system icon atlas and `WinUI.createIcon` API, with styles available inside application windows

### Changed

- Updated Microhard Store to 1.1.0 with a redesigned library, app icons, and progress feedback for package operations
- Added display names, package types, and icon URLs to the Store catalog and unified generation of the Store and system package indexes
- Protected Microhard Store, File Explorer, and Command Prompt from removal and restored missing copies during boot. Boot also remembers which optional system apps were uninstalled
- Saved taskbar pin order across reloads and migrated existing layouts
- Reworked WinUI context menus in TypeScript and updated system UI and Settings to use the shared icon atlas
- Updated the README translations and Info app to describe the current package, Store, Shell, and developer features
- Renamed the package key generation command to `generate:package-key` and added `generate:system-icons`
- Updated bundled application packages and generated build assets

### Improved

- Verified package downloads against the catalog and serialized operations on the same package, with rollback if the registry write fails

### Fixed

- Fixed taskbar icons staying partially transparent or shifting the centered row during startup
- Fixed running app icons moving to the end of the taskbar when pinned
- Fixed Microhard Store failing to reopen after an update by waiting for the previous processes to exit
- Fixed the desktop Open context menu item's class name

### Removed

- Removed bundled Fluent icon fonts and replaced system icon glyphs with the generated icon atlas
- Removed the legacy WinUI selection script and an obsolete Settings test page

## v1.1.0-beta.7 (2026-12-12)

### Added

- Added **FPS Meter** as an installable package (`Microhard.FPSMeter`)
- Added shell input and stderr redirection (`<`, `2>`, and `2>>`) and the `&` command separator
- Added regression coverage for command parsing, shell execution, and WRT standard streams
- Added WRT type declarations for the `child_process` module and missing process, terminal, and shell APIs

### Changed

- Reorganized OS internal modules into dedicated runtime, UI, storage, and error-handling directories
- Refactored the startup process by separating system resource integrity checks and package provisioning from the boot entry point
- Updated internal module dependencies and build configuration to reflect the new architecture
- Refactored BrowserWindow default stylesheet loading to use a build-time generated Data URL
- Removed the runtime dependency on `C:/Winbows/System/styles/app.css`
- Updated Webpack CSS handling to support raw CSS imports through a custom loader
- Refactored process environment generation to support user-specific contexts
- Updated default process environment variables, including `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `PATH` and `PATHEXT`
- Made reserved environment variables process-specific
- Added support for launching WRT processes with a console window through `--with-console-window`
- Reworked WRT process and child process standard streams, terminal connections, and lifecycle handling
- Updated Command Prompt and its console container to share terminal handling and run foreground programs through the shell
- Reorganized File Explorer and File Picker around shared navigation, selection, layout, and filesystem components
- Updated bundled application packages and generated build assets

### Improved

- Improved shell command parsing, executable lookup through `PATH`, session environment handling, pipelines, and exit status propagation
- Improved file management commands, including wildcard directory listings, destination handling, and directory removal checks
- Improved File Picker footer layout and selected item display
- Serialized filesystem append operations to prevent concurrent writes from overwriting each other

### Fixed

- Fixed duplicate WRT declarations causing the TypeScript type check to fail

### Removed

- Removed the legacy Command Prompt implementation and its standalone build configuration

## v1.1.0-beta.6 (2026-12-09)

### Fixed

- Fixed font loading failure caused by incorrect directory casing

## v1.1.0-beta.5 (2026-12-09)

### Added

- Added signed package support for applications and system packages, including package signing, verification, installation, and loading
- Added Ed25519-based package signing and verification with trusted key management for system packages
- Added a package manager with package installation, updates, removal, registration, and integrity verification
- Added automatic provisioning and verification of bundled system packages
- Added an application catalog for resolving applications through registered commands and URI protocols
- Added the Microhard Store for browsing available packages, viewing installed packages, and installing applications
- Added a binary shortcut format (WBLK) and APIs for creating, reading, and identifying shortcuts
- Added a Properties dialog and a Copy as path action to File Explorer and Desktop context menus
- Added a Network panel to Developer Tools for inspecting network requests and responses
- Added a reusable virtual scrolling component with support for variable-height items
- Added the Command Prompt system application
- Added an application scaffolding CLI with GUI, CLI, and Rollup-based project templates
- Added third-party license notices and license texts for production dependencies

### Changed

- Migrated bundled applications to the signed package architecture and reorganized application package layouts
- Reworked the WRT runtime, launcher, and module loading system to support package-based execution and package-scoped module resolution
- Replaced legacy application lookup and launch paths with the application catalog and package-aware execution APIs
- Separated filesystem operations from resource URL handling
- Centralized system filesystem initialization and legacy filesystem migration
- Expanded the NodeFS API with additional filesystem operations, recursive directory handling, and file handle support
- Reworked application creation tooling and package build pipelines to generate package archives, metadata, indexes, and signatures
- Updated File Explorer, Paint, Photos, and other applications to use the revised package structure and runtime APIs
- Updated application and WRT APIs to use the revised filesystem, resource, and package interfaces

### Improved

- Hardened VFS path lookup, inode validation, directory entry handling, and corruption recovery
- Improved filesystem error reporting and NodeFS compatibility
- Improved BrowserWindow icon resolution and tab management, including animated tab reordering
- Improved taskbar application identity, icon management, and drag-and-drop reordering
- Improved Desktop selection rendering and file drop handling
- Improved Developer Tools tab scrolling and overflow indicators
- Improved boot-time resource integrity checks and recovery of missing system resources
- Improved crash diagnostics, bug reporting, and debug log export
- Improved Photos file extension handling to be case-insensitive
- Improved IndexedDB storage capacity handling when browser storage estimation fails
- Added a fallback HMGR interface for environments without Service Worker support
- Made package archives reproducible by using deterministic file ordering and timestamps

### Removed

- Removed the legacy WRT runtime implementation in favor of the new modular runtime and launcher
- Removed obsolete bundled application resources and legacy application layouts as part of the package migration

## v1.1.0-beta.4 (2026-08-27)

### Added

- Added Vercel configuration for serving the static `public` build and returning the Winbows 404 page for unknown routes

### Changed

- Separated `find` and `findstr`: `find` now performs literal searches, while `findstr` supports wildcard matching by default and regular expressions through `/r`
- Expanded `find` and `findstr` with Windows-style filtering, matching, line-number, count, file-name, and offset options
- Updated `tree` to render a recursive Windows-style hierarchy with Unicode branches by default and ASCII branches through `/a`
- Updated File Explorer to display drive roots with a drive icon and a drive-qualified title
- Updated `.gitignore` rules to ignore `.env*` files

### Fixed

- Fixed `find` pipeline errors so invalid arguments report `FIND: Parameter format incorrect` without an additional pipeline-stage error
- Fixed `find /n` and `findstr /n` to use `line:` line-number prefixes
- Fixed `Delete` handling in CMD and CMD containers so it deletes the character after the cursor instead of inserting an invisible control sequence
- Made control characters visible during editable CMD input while keeping cursor placement aligned with their visible representation
- Fixed VSCode startup so malformed persisted workspace state does not prevent the editor from opening

## v1.1.0-beta.3 (2026-08-26)

### Added

- Added regression coverage for Windows-style VFS filename validation, including invalid characters, control characters, path normalization, and filesystem operation bypasses
- Added volume-qualified paths to filesystem errors so public APIs report paths such as `C:/Users/file.txt`
- Added built-in `/?` help output for registered shell commands
- Added `dir` directory/file filtering and name-order options, `tree /f`, and `taskkill /im` process-name matching

### Changed

- Improved shell pipeline status handling so `findstr` returning no matches works correctly with `&&`, `||`, and subsequent pipeline stages without printing a spurious error
- Updated `dir`, `tree`, `del`, and `taskkill` usage text to document only supported options

### Fixed

- Fixed VFS operations accepting Windows-invalid filename characters in path segments
- Fixed shell errors being wrapped or printed twice instead of displaying the underlying filesystem error
- Fixed `del` confirmation and failure status handling
- Fixed `taskkill /pid` to terminate the selected process rather than only assigning its exit code

## v1.1.0-beta.2 (2026-08-26)

### Fixed

- Fixed desktop shortcut loading when missing VFS resources returned an HTML fallback response instead of the expected JSON shortcut data

## v1.1.0-beta.1 (2026-08-26)

### Added

- Introduced a new volume-aware virtual filesystem architecture with a dedicated `C:` system volume
- Added automatic migration support for data stored using the legacy filesystem
- Added Node.js-like filesystem and `path` APIs for WRT applications
- Added filesystem events and improved file URL handling
- Added a kernel-managed WRT process manager with process IDs, parent process IDs, process states, and signal handling
- Added new `stdin`, `stdout`, `stderr`, and TTY stream implementations
- Added functional WRT child process support for `spawn()`, `exec()`, `execFile()`, and `fork()`
- Added shell pipelines using `|`
- Added shell output redirection using `>` and `>>`
- Added `%NAME%` environment variable expansion
- Added additional file and text-processing shell commands
- Added direct local HTML rendering to `BrowserWindow`
- Added `BrowserWindow.loadFile()`
- Added popup window support
- Added Seti file icons and additional editor APIs to the built-in VSCode application
- Added generated WRT type declarations for the VSCode editor
- Added reorderable taskbar application icons

### Changed

- Replaced the legacy filesystem integration with the new system VFS
- Migrated system components and applications to the new filesystem APIs
- Reworked the WRT process lifecycle and child process model
- Reworked the shell parser and command execution pipeline
- Moved Explorer into its own WRT GUI process with a unified process and shell lifecycle
- Reworked Command Prompt to use the new Shell and WRT runtime
- Improved `BrowserWindow` and window lifecycle behavior
- Reworked the built-in VSCode editor integration
- Consolidated the main site and kernel build pipeline around Webpack
- Moved deployable site output under `public/`
- Added Webpack-managed HTML templates, CSS extraction and minification, and content-hashed page assets

### Improved

- Improved filesystem path consistency and volume handling
- Improved File Explorer integration with filesystem changes
- Improved taskbar icon positioning, reordering, and animations
- Improved Task View behavior
- Improved WRT SDK declarations and child process examples
- Improved application and popup window handling

### Removed

- Removed the legacy standalone Command application implementation
- Removed obsolete filesystem and process integration code
- Removed the previous standalone build ID and manifest generation flow

## v1.0.0 (2026-03-16)

### Added

- Released the first stable version of Winbows11

## v1.0.0-rc.1 (2026-03-16)

### Added

- Added support for running interactive CLI applications inside the terminal
- Added the new `Explorer.FilePicker` API for easier file browsing and selection
- Added configurable application headers
- Added sub-window support for GUI applications

### Improved

- Improved the loading screen to reduce lag and provide a smoother experience

### Fixed

- Fixed desktop icons not displaying correctly
- Fixed minimized windows disappearing from Task View after repeated toggling
- Fixed an issue where closing a tab in a TabView window did not automatically focus the remaining tab

## v1.0.0-beta.16 (2025-10-23)

### Added

- Added automatic title and icon updates for TabView windows when the active tab changes, its title or icon changes, or a tab receives focus

### Fixed

- Fixed taskbar thumbnail icons not being displayed
- Fixed Task View not automatically closing when a new window was opened

## v1.0.0-beta.15 (2025-10-21)

### Added

- Added taskbar application icons
- Added the Start menu
- Added window animations
- Added Task View

### Fixed

- Fixed the remaining installation time incorrectly displaying a negative value after installation completed
- Fixed installation failures caused by incorrect build metadata
- Fixed arguments such as `--key="value"` being parsed as `{ key: '"value"' }` instead of `{ key: 'value' }`
- Fixed the Mica background layer extending beyond the window viewport after resizing and causing visual overflow artifacts

## v1.0.0-beta.14 (2025-10-08)

### Added

- Added taskbar icons *(implemented in `v1.0.0-beta.15`)*
- Added the Settings application for the WRT environment
- Added the Start menu *(implemented in `v1.0.0-beta.15`)*
- Added type declarations for the WRT global object

### Fixed

- Restored the accidentally deleted `init.js` file
- Fixed task icon display issues in the Developer Tools Tasks tab and Task Manager
- Fixed an issue in File Explorer where changing the path in one tab also changed the path in another tab

## v1.0.0-beta.13 (2025-10-05)

### Breaking Changes

- Changed the system loading process
- Rewrote the WRT constructor and APIs

### Added

- Added debug logging
- Added the `System` object to the WRT context
- Added `System.shell`, an instance of the `ShellInstance` class
- Added `process.args`

### Changed

- Updated the Developer Tools console to `v1.3.2`
- Improved the `taskkill` command

## v1.0.0-beta.12 (2025-09-12)

### Added

- Added the `ver` command to the command registry
- Added the Developer Tools Tasks tab

### Changed

- Changed the BSOD background color
- Updated the Developer Tools console to `v1.3.1`

## v1.0.0-beta.11 (2025-09-04)

### Added

- Added icons to the taskbar
- Added a crash handler

### Fixed

- Fixed issues in the Task Manager application

## v1.0.0-beta.10 (2025-09-01)

### Fixed

- Fixed crashes when opening the Edge and Task Manager applications

## v1.0.0-beta.9 (2025-08-30)

### Added

- Added `minWidth` and `minHeight` options to the `BrowserWindow` class

## v1.0.0-beta.8 (2025-08-30)

### Fixed

- Fixed a theme issue in the BrowserWindow toolbar context menu

## v1.0.0-beta.7 (2025-08-29)

### Fixed

- Fixed the `cd` command

## v1.0.0-beta.6 (2025-08-28)

### Added

- Added a resizer bar to Developer Tools

### Fixed

- Fixed application window titles
- Improved Mica effect performance by reducing image quality

## v1.0.0-beta.5 (2025-08-28)

### Fixed

- Fixed the Mica effect
- Fixed issues in the Developer Tools Performance tab

## v1.0.0-beta.4 (2025-08-27)

### Added

- Added the `start` command to the command registry
- Added the application registry

### Fixed

- Fixed application window sizing and Snap preview sizing

## v1.0.0-beta.3 (2025-08-26)

### Fixed

- Fixed the window opening animation

## v1.0.0-beta.2 (2025-08-25)

### Changed

- Integrated the console window into Developer Tools

## v1.0.0-beta.1 (2025-08-21)

### Added

- Added a new code execution environment called WRT (Winbows Runtime)
- Added a debug console for WRT
- Added a new filesystem schema

### Changed

- Moved code execution from Web Workers to the WRT environment, allowing access to the `window` object from both background and content scripts
- Changed the executable file extension from `.wexe` to `.wrt`
- Replaced ES module-style imports and exports with Node.js-like module loading

## v0.2.0 (2025-07-04) [5d4d0ad59ac0dc4f14851ef0498f63e2c317851f]

### Added

- Added the Notepad and Settings applications
- Added the Mica effect *(beta)*
- Added dark theme support *(beta)*
- Added window animations
- Added reorderable taskbar icons

## v0.1.0 (2024-10-06) [654c474cb676b8c8d06c977ce50fda321e13c5e8]

### Added

- Added the installation page
- Added desktop shortcuts
- Added the Info application
- Added the Quick Settings panel
- Added the sidebar
- Added the Microhard Edge web browser
- Added VSCode, Paint, Command, Task Manager, FPS Meter, Photos, Network Listener, and JSON Viewer
- Added the taskbar context menu

## v0.0.0 (2024-08-27) [8d04c3c1f5ee04dcf4df6ec0849917248d3998f1]

### Added

- Added the lock screen
- Added a taskbar with application icons
- Added the Start menu
- Added desktop background support
- Added File Explorer

## Initial commit (2024-07-14)
