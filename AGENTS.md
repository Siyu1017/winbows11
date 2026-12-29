# Winbows11 Agent Instructions

This file defines repository-wide instructions for AI coding agents working on Winbows11.

Follow these instructions unless the user explicitly requests otherwise. Inspect the existing implementation before making changes, and preserve established project conventions.

## 1. Project Overview

Winbows11 is a browser-based desktop operating system with a Windows-inspired user interface.

Its architecture includes:

- WRT, a custom application runtime and process system.
- A virtual filesystem (VFS) backed primarily by IndexedDB.
- A Package Manager and package-based application system.
- Explorer Shell, desktop, taskbar, Start Menu, and window management.
- BrowserWindow and ShadowRoot-based application interfaces.
- A virtual networking layer and system services.
- User profiles, known folders, and environment variables.

Winbows11 runs inside a browser. Do not assume that native Node.js, operating-system, or filesystem capabilities are available at runtime.

## 2. General Development Rules

- Inspect relevant source files and existing implementations before proposing or implementing changes.
- Prefer existing utilities, abstractions, and conventions over introducing new ones.
- Keep changes focused on the requested task.
- Do not perform unrelated refactoring or repository-wide reorganization without explicit approval.
- Avoid unnecessary dependencies and architectural complexity.
- Preserve backward compatibility unless breaking changes are explicitly authorized.
- Do not silently remove existing functionality, tests, or error handling.
- Avoid modifying generated build artifacts unless the task explicitly requires it.
- Do not stage, commit, merge, push, or create releases unless explicitly requested.

## 3. Repository Organization

Respect the existing directory structure.

- `src/`: Application and operating-system source code.
- `src/os/`: Core operating-system components.
- `src/packages/`: Package-related source and system applications.
- `scripts/`: Build, packaging, release, and repository maintenance utilities.
- `tests/`: Tests, fixtures, and supporting test resources.
- `tests/scripts/`: Persistent automated test scripts, browser tests, regression tests, audits, and verification utilities.

### Test script placement

**Never place new test scripts under the root `scripts/` directory.**

Before creating tests, inspect `tests/` and follow the existing organization.

Place new persistent test scripts in `tests/scripts/`, using existing feature-specific subdirectories where appropriate.

Do not create redundant test directories or duplicate existing test suites.

Temporary debugging and investigation scripts should not remain in the repository. If they reveal a reproducible bug, convert the reproduction into a maintained regression test.

When moving tests, update affected imports, relative paths, package scripts, documentation, and CI references.

Do not move actual build or maintenance tools out of `scripts/`.

## 4. WRT Runtime and Process System

- Treat WRT as the application execution environment, not as ordinary Node.js.
- Preserve the distinction between GUI and CLI processes.
- Respect process lifecycle, exit behavior, keep-alive semantics, and child-process relationships.
- Preserve correct stdin, stdout, and stderr routing.
- Do not assume that terminating a WRT process automatically cleans up arbitrary global DOM modifications, event listeners, timers, or third-party library state.
- Do not bypass existing process identity or application security mechanisms.
- Keep runtime-specific behavior within the appropriate WRT or system layer.

## 5. Virtual Filesystem and Persistent Data

The VFS stores user and system data and must be treated as a data-integrity-critical subsystem.

- Never assume the filesystem is backed by a native disk.
- Preserve IndexedDB transaction boundaries and cross-runtime consistency.
- Do not replace transactional operations with unsafe read-modify-write sequences.
- Do not assume in-memory locks provide cross-tab or cross-runtime synchronization.
- Do not silently overwrite, delete, or migrate user data.
- Preserve filesystem metadata and established path semantics.
- Treat interrupted operations, retries, and concurrent modifications as expected scenarios.
- Validate paths and enforce containment before filesystem mutations.
- Never weaken data-integrity checks merely to make tests pass.

Changes to the VFS, storage drivers, migration system, or package installation logic require appropriate persistent-storage regression tests.

## 6. User Profiles and Migration

- Resolve user-specific paths through the existing User Profile and Known Folder APIs.
- Do not introduce new hard-coded user profile paths.
- Treat account identity and profile path as separate concepts.
- Do not automatically change a profile path when a username or display name changes.
- Preserve legacy user data during migrations.
- Respect migration versioning, execution guards, persisted conflict mappings, and completion verification.
- Never mark a migration complete unless its required consistency checks succeed.

## 7. Package System

- Preserve package identity and manifest conventions.
- Respect existing package integrity and signature-verification mechanisms.
- Do not bypass verification or weaken security checks to make installation succeed.
- Keep Package Manager, Package Reader, WRT Loader, and Explorer responsibilities appropriately separated.
- Do not assume a planned feature is already implemented.

## 8. Explorer, Windows, and UI

- Respect the existing Explorer Shell and window-management architecture.
- Account for ShadowRoot boundaries when handling DOM, events, and styles.
- Preserve application lifecycle and resource cleanup behavior.
- Avoid unnecessary global event listeners or global DOM mutations.
- Prefer efficient rendering and avoid unnecessary synchronous work on the main thread.
- Follow the existing animation, styling, icon, and localization conventions.
- Do not introduce hard-coded user-visible strings when an established localization mechanism should be used.

## 9. Performance

Winbows11 is performance-sensitive, particularly on mobile browsers.

- Avoid unnecessary main-thread blocking.
- Avoid repeated large allocations and excessive copying of binary data.
- Avoid unnecessary IndexedDB operations, especially inside loops.
- Do not introduce per-operation persistent logging or expensive instrumentation without justification.
- Consider memory usage, startup latency, and browser responsiveness.
- Measure performance-sensitive changes when practical.

## 10. Testing and Verification

Before declaring a task complete:

1. Run relevant existing tests.
2. Add or update regression tests for behavior changes and bug fixes.
3. Run TypeScript type-checking when TypeScript code is affected.
4. Run the production build when relevant.
5. Report which checks passed, failed, or could not be executed.

For filesystem, migration, package installation, or persistence changes, prefer tests using real persistent IndexedDB behavior in addition to unit tests.

Do not modify assertions, skip tests, or delete failing tests merely to produce a passing result.

## 11. Git and Change Management

- Inspect the working tree before making changes.
- Preserve unrelated uncommitted changes.
- Never assume the working tree is clean.
- Do not overwrite or revert changes that may belong to the user or another agent.
- Do not stage, commit, merge, rebase, reset, push, or publish without explicit authorization.
- Keep generated files and temporary artifacts out of commits unless required.

## 12. Completion Reports

When completing a task, provide:

- A concise summary of what changed.
- Important architectural decisions.
- Files or subsystems affected.
- Tests and build results.
- Remaining limitations or known risks.
- Any manual verification still required.

Distinguish verified results from assumptions. Do not claim that a feature or bug fix is complete when relevant checks have not passed.
