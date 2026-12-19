# Winbows Devtool

Local component library for the Winbows11 kernel. Console and Object Inspector share one runtime bundle with their CSS Modules embedded.

## Development

Run from `src/lib/devtool`:

```sh
pnpm install
pnpm typecheck
pnpm build
```

Use `pnpm dev` to rebuild the bundle when component sources or styles change.

Edit components in `console/src` and `object-inspector/src`. The build generates TypeScript entry points, the bundled runtime and type declarations under `dist/`. Include the generated `dist/` files when committing component changes so Winbows11 can build without installing the devtool's development dependencies.

When adding a component, export it from `index.ts` and add its generated public entry in `rollup.config.js`.

## Integration

Import components through the generated entry points:

```ts
import Console, { type ConsoleMethods } from "./dist/console";
import ObjectInspector from "./dist/object-inspector";
```

The combined entry point is `dist/index.ts`. Component styles are injected by the bundled runtime, so the consumer does not need any CSS Modules configuration.
