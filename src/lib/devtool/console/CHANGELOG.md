# Changelog

## Unreleased

## v1.5.0

### Changed

- Migrated the Console and Object Inspector source to TypeScript with strict API declarations.
- Renamed the Console class, styles, methods type, and DOM element properties to match the Console component.

### Fixed

- Restore console output automatically when the console becomes visible or is resized.
- Preserve scrolling and nested group state when logs change size or arrive in bursts.
- Use the bundled ObjectInspector with lazy previews, shared console scrolling, and safe expansion of objects, arrays, Maps, and Sets.
- Reduce DOM creation and layout work by rendering only the visible range of console logs and inspector rows.
- Fixed some issues caused by asynchronous updates
- Include stack trace when logging Error objects
- Fix `console.group` not including the top-level element
- Fix %o and %O format specifiers being reversed

## v1.4.2

### Fixed

- Resolved an issue where continuous high-volume log output could cause the console to stop updating

## v1.4.1

### Fixed

- Fixed an issue where the "Value" column was still created and resulted in empty rows when the first argument of `console.table` was an object whose properties were all objects

## v1.4.0

### Added

- Support for prototype properties

### Fixed

- Resolved issues with `console.table` when an Object is passed as the first argument
- Fixed an issue where object viewers wrapped by `console.error`, `console.warn`, and similar methods would clip content when their width exceeded the container, preventing the full content from being displayed

## v1.3.2

### Fixed

- The line break issue in `console.log` when applying styles

## v1.3.1

### Fixed

- Refined the regular expression used for Local URL detection

## v1.3.0

### Added

- Support Objects that use Symbols as keys

## v1.2.1

### Fixed

- Refined the regular expression used for URL detection

## v1.2.0

### Added

- Highlight URL

### Fixed

- Logs were considered duplicates based solely on content, ignoring their type.

## v1.1.2

### Fixed

- Incorrect log item size measurement

## v1.1.1

### Fixed

- Background styling for `console.error` icon and count
- Issue where clicking on expandable objects in `console.warn` or `console.error` would also expand the stack trace

## v1.1.0

### Fixed

- Repeated warn / error / info count background

## v1.0.0
