# Local signing and releases

Winbows11 has independent Kernel and Package build commands. Official release signing takes place on the local signing workstation. The release pipeline produces a verified, immutable static snapshot under `dev/releases/ready/<Build ID>/public`, allowing the existing `public/` working tree and development outputs to remain available.

## Development builds

| Command | Output |
| --- | --- |
| `npm run types:generate-vscode` | `src/packages/apps/Microhard.VisualStudioCode/wrt.d.ts` |
| `npm run packages:build-app` | Candidate archives and indexes in `dev/packages/` |
| `npm run packages:build-app -- --local` | All packages and both indexes in `public/packages/` |
| `npm run packages:build-app -- <package-name> --local [--watch]` | One package and its indexes in `public/packages/` |
| `npm run keys:generate` | Two independent Ed25519 key pairs at the configured paths |
| `npm run packages:bootstrap [-- <package-name>]` | Verified custom package snapshot and active `public/packages/` |
| `npm run packages:build-app -- <package-name> --watch` | Updated candidate package |
| `npm run build`, `build:prod`, `build:dev`, `build:watch` | Kernel and frontend assets in `public/` |

The declaration bundle reads authoritative `.d.ts` files under `types/wrt/`. It assembles the existing Monaco-compatible declaration format using UTF-16 code-unit order and consistent line endings. No Kernel compilation or release sequence allocation occurs during this step.

The Kernel and frontend build generates the ignored `public/index.html`, scripts, styles and build metadata. The kernel runs the full resource installer during startup when the user selects Install. A development checkout needs a verified signed baseline in `public/packages/` followed by `npm run build:dev` or `npm run build:prod` before starting either local server. These commands verify the active catalog and package artifacts in `public/packages/` using the selected public keys and require neither private signing keys nor release history. Standalone browser tests that serve the working `public/` pages also require a build first.

The candidate system package index is named `system-packages.candidate.json`. It carries no release sequence or catalog signature. The development server overlays ordinary application candidates from the selected candidate directory and serves the active signed system packages from `public/packages/`.

### Updating local packages in a running desktop

Start Winbows with a verified `public/packages/` baseline and keep the desktop open. Official maintainers can use the configured system and catalog keys. For independent development keys, use bootstrap to create the first baseline. If official history needs initialization, first confirm the baseline came from the published release.

Edit Settings, then run this command from the repository root in another terminal.

```powershell
npm run packages:build-app -- Microhard.Winbows.Settings --local
```

Add `--watch` to rebuild that package on subsequent edits. A named build preserves other local packages and their index entries. To rebuild all packages from the current sources in one batch, omit the name and `--watch`.

```powershell
npm run packages:build-app -- --local
```

Run each app's own build first if it requires compilation. Use one local package writer at a time. The builder verifies the active baseline, builds all selected packages in temporary storage, then updates the Store index and system catalog. It signs each rebuilt system package and signs a changed catalog once at the **existing local sequence**. Rebuilt system archives use local URLs even when the published catalog uses a CDN. An ordinary app update alone leaves the signed catalog intact.

The builder verifies the entire result before replacing `public/packages/` once. Build, signing or verification failures leave the active packages available. For rebuilt ordinary apps with existing candidate overlays, the builder also refreshes those candidates and their index entries so the dev server serves the same versions. Without `--local`, the builder continues to write candidates only.

In Microhard Store, choose **Check for updates**, **Update** and **Open**. Close any old app window before opening the replacement. A different archive hash is sufficient at the same version. A reload can install the update during system package provisioning before the Store check. The running kernel must already expose the APIs the app uses. Rebuild the kernel when you need its recorded catalog identity to match the current local catalog.

A locally signed catalog can share a sequence with a different published catalog and pass official runtime verification when signed with the official keys. Keep `public/` for local use. The local command leaves release history, snapshots and `latest.json` untouched. Use the verified release snapshot for deployment.

## Local development signing for independent checkouts

Each checkout uses one set of source public keys, one history at `keys/catalog-release-history.json`, one lock at `keys/official-release.lock` and one release root at `dev/releases/`. Node.js 24 resolves private key paths relative to the repository root. Process environment values override `.env.local`, which overrides the tracked `.env`. Keep signing files inside the checkout under the ignored `keys/` directory.

Use Node.js 24 in a separate development checkout. Git ignores generated packages, HTML, build metadata, scripts and styles. Install dependencies and generate two independent Ed25519 key pairs:

The generator uses the two configured private key paths. Set overrides in `.env.local` before running it. A private filename ending in `-private.pem` pairs with `-public.pem` in the same directory. For `example.pem` the public file is `example-public.pem`. The defaults are shown below.

```dotenv
WINBOWS_SYSTEM_PRIVATE_KEY_PATH=keys/winbows-system-private.pem
WINBOWS_CATALOG_PRIVATE_KEY_PATH=keys/winbows-catalog-private.pem
```

```bash
npm ci
npm run keys:generate
```

Existing pairs show their SHA-256 fingerprints. Incomplete, invalid or mismatched pairs show a warning. Type `replace system key` or `replace catalog key` to replace one pair. When both need replacement, type `replace all signing keys`. Any other input or EOF cancels the entire command. The generator refuses keys matching either official pin. Back up keys before replacing them. A sudden interruption can leave the original files with a `.previous` suffix in the hidden `.<private filename>.generating` directory alongside the key. Check the retained pair before restoring it and clearing the interrupted staging directory. Changing a key requires updating the corresponding source public key. An existing history stays bound to its original keys.

Copy `keys/winbows-system-public.pem` into `SYSTEM_PACKAGE_PUBLIC_KEY` in `src/shared/packages/system-key.js` and `keys/winbows-catalog-public.pem` into `SYSTEM_CATALOG_PUBLIC_KEY` in `src/shared/packages/catalog-key.js`. Keep both `OFFICIAL_*` pins intact.

```bash
npm run packages:bootstrap
npm run build:dev
npm run start:dev
```

For an older checkout with official signed packages, use `npm run packages:bootstrap -- --replace-published-baseline` for the first bootstrap. Keep the keys and history under the ignored `keys/` directory. Bootstrap validates both key pairs and activates a verified snapshot. It starts at the minimum catalog sequence only when there is no existing history or release output. The history binds both public key fingerprints.

Restore missing history and its matching snapshots from backup. Preserve any previous history under `keys/local/` together with its snapshots under `dev/releases-local/`. Use a separate checkout for different keys. If signing was interrupted, inspect the owner of the lock and run `npm run packages:bootstrap -- --recover-lock` only after the owner exits. Retry bootstrap to resume the pending snapshot or directory exchange.

To create and activate a new custom snapshot, run the app build where applicable, stop the development server, and run `npm run packages:bootstrap -- <package-name>`. The command reuses the last verified snapshot for other packages, rebuilds the selected one, verifies the whole snapshot and signs the catalog. Rebootstrap all packages when package membership or generated WRT declarations change. Unchanged system catalog entries reuse the signed sequence. Rebuild the Kernel when the trust root or catalog build metadata changes, and restart any running build watcher. Close old browser tabs before switching signing keys.

Official release, verification and Vercel preparation require the two official public key pins. Official signing also checks both private keys.

## First-time history initialization

On the designated signing workstation, initialize the local release history once from the latest existing official catalog and its verified package artifacts.

```powershell
npm run packages:release -- --initialize-history
```

The command validates the current `public/packages/` catalog and all indexed packages. A locally signed catalog can also pass these checks. Confirm the folder contains the latest published baseline before initializing. It preserves the catalog sequence and signature. It refuses to overwrite existing history or initialize when retained official release artifacts indicate that history may have been lost.

Securely back up `keys/catalog-release-history.json` together with the existing system and catalog signing keys. This ignored local file is the authoritative sequence history. If it is missing or invalid after initialization, restore the latest backup. Use one designated signing workstation, or transfer its complete history and keys before switching machines. Independent copies of the signing state are outside the guarantees of the local lock.

The pinned catalog and package keys live in `src/shared/packages/`. Signing keys remain local. No deployment artifact contains a private key.

## Official release

```powershell
npm run types:generate-vscode
npm run release:check
npm run release
```

`release:check` runs TypeScript checking, the Package Signing, bootstrap, catalog/release and WRT parser Node regressions, Package migration/integrity and trust-root-switch browser suites, and the full-boot WRT stdio regression. It bootstraps isolated package fixtures using temporary signing keys and histories, and compiles boot assets into test-specific directories. On a fresh checkout, generate the WRT declarations first to ensure their canonical contents and line endings; a development or production Kernel build also does this. The checks can then run without working-tree packages, scripts, styles or signing keys. The browser is discovered from the standard Chrome/Edge locations, or supplied with `npm run release:check -- <Chromium executable>`. A failing check stops the command.

The four phases are:

1. Generate the VSCode declaration bundle.
2. Build and authenticate all packages, read and validate the release history, reuse the existing signed catalog when release entries are identical, or allocate exactly one additional sequence for changed entries. Verify and retain the package snapshot.
3. Compile the production Kernel and frontend once against that exact package snapshot. The Build ID and resource manifests record the authenticated catalog sequence, canonical payload fingerprint and exact catalog file hash.
4. Validate Kernel, HTML, resource and package consistency, hash the complete static tree and generate `release-manifest.json`. Generate and verify a ZIP archive containing those same static files.

The combined release is marked ready only after all phases succeed. `dev/releases/latest.json` identifies the latest verified release. Retain `dev/releases/ready/<Build ID>/winbows11-<Build ID>.zip` and the ready directory locally as the verified release archive and snapshot. The ZIP contains the same public bytes that Vercel receives. GitHub release tags and documentation can be published independently; no generated release archive or production output needs to be uploaded to GitHub.

For a standalone official Package Release, first generate the current declarations and then run:

```powershell
npm run types:generate-vscode
npm run packages:release
```

With existing official history, the package operation verifies its referenced snapshot when present and builds from source. It uses the last authenticated history entry for sequence allocation and retains verified snapshots in `dev/releases/packages/`. Local changes in `public/packages/` do not affect this process. Catalog sequences are independent of package version numbers. The former `WINBOWS_CATALOG_SEQUENCE` override is unsupported. `WINBOWS_CATALOG_ARCHIVE_ORIGIN` accepts an HTTP(S) CDN base URL, including an optional directory prefix. For example, `https://cdn.example.com/releases/` generates signed archive URLs under `/releases/packages/`. The catalog signs the original metadata and archive locators, identity, version and archive hash. Runtime resolution permits normal redirects and relative locators while verifying the downloaded package against the authenticated catalog.

## Failure and retry

The local official release lock prevents concurrent signing and combined releases. If a process fails normally, its lock is released. If it crashes, inspect the owner recorded in `keys/official-release.lock` and use the recovery command only after the owner has exited:

```powershell
npm run packages:release -- --recover-lock
```

An authenticated pending catalog and package-artifact fingerprint are journaled in local history before the candidate package directory is promoted. A retry verifies and completes that pending transaction, including an interruption after promotion. Existing ready releases and verified package snapshots are retained if a later phase fails. Incomplete builds have an `incomplete-*` directory with a `status.json` identifying the failed phase. Unchanged inputs reuse the last catalog sequence and signature on retry.

Verify a ready release at any time:

```powershell
npm run release:verify
npm run release:verify -- <Build ID>
```

## Local Vercel prebuilt deployment

The signing workstation owns release checks, declaration generation, Package Release, Catalog signing, production Kernel compilation and artifact verification. GitHub holds source, branches, commits, tags and release documentation. Vercel serves the static files prepared from the verified local snapshot through Build Output API v3. `dev/releases/`, Vercel's local metadata and signing keys are ignored by Git. The working `public/` assets and published package baseline are separate from the official ready release output. The legacy GitHub Pages workflow is manual-only and independent of this Vercel process. It uploads the repository checkout as-is. The checkout lacks the generated scripts, styles, build metadata and packages required to run Winbows11.

### Initial project linking (manual)

Install the Vercel CLI locally and sign in if necessary. From the repository root, select the existing project and team explicitly.

```powershell
vercel login
vercel link --project <project-name-or-id> --scope <team-slug>
```

Choose the intended stable or beta Vercel project. The local association in `.vercel/project.json` takes precedence. A repository link in `.vercel/repo.json` also works when exactly one project is mapped to the repository root. The preparation command creates a direct project link inside the isolated deployment workspace using that project's IDs. Ambiguous, missing or conflicting links, including conflicting `VERCEL_PROJECT_ID` and `VERCEL_ORG_ID` overrides, fail preparation. Check the printed project name and ID against the intended project in the Dashboard before deploying. [Vercel project linking](https://vercel.com/docs/cli/project-linking), [Vercel link](https://vercel.com/docs/cli/link).

### Subsequent production deployments

Run the local commands from the repository root.

```powershell
npm run types:generate-vscode
npm run release:check
npm run release
npm run deploy:prepare-vercel
```

Preparation verifies the ready release status, Build ID, Package Release fingerprint, complete public manifest and local ZIP archive. It copies all public files to an isolated workspace under `dev/releases/vercel/`, validates byte-for-byte equality, and writes the release's Build Output API v3 routing configuration and the local project link. New ready releases record the routing file hash; older ready releases are accepted when their routing agrees with the current repository configuration. Incomplete or inconsistent workspaces fail verification. [Build Output API configuration](https://vercel.com/docs/build-output-api/configuration), [static output](https://vercel.com/docs/build-output-api/primitives).

The command prints the Release Build ID, Catalog Release Sequence, verification status, precise workspace path, associated Vercel project and exact deployment command. Execute the printed command manually, using its explicit working directory.

```powershell
vercel deploy --prebuilt --prod --cwd "<prepared workspace>"
```

The equivalent command from inside the prepared workspace is:

```powershell
Set-Location "<prepared workspace>"
vercel deploy --prebuilt --prod
```

Always use the prepared workspace. A repository-root `.vercel/output` from an earlier Vercel build may still exist. The CLI uploads the selected `.vercel/output` directly in prebuilt mode, so the working directory matters. No Vercel Build, Package build or Kernel compilation is required during deployment. [Vercel prebuilt deployment](https://vercel.com/docs/cli/deploy#prebuilt).

If deployment is delayed, return to the repository root and revalidate the workspace immediately before using the printed deployment command.

```powershell
npm run deploy:prepare-vercel -- --verify "<prepared workspace>"
```

Verification checks the latest ready Build ID, exact static file hashes, routing configuration, and local and workspace project links. A missing, stale, modified or incorrectly linked workspace is rejected. A bare Vercel CLI invocation cannot check Winbows11's release manifest or latest-release state itself; prepare or revalidate immediately before uploading. For an explicitly selected retained release, `npm run deploy:prepare-vercel -- <Build ID>` prepares that snapshot and the printed recheck command also includes that Build ID. Deliberately redeploying a retained release that uses the current runtime catalog policy is supported when its authenticated catalog meets the client's `MIN_SYSTEM_CATALOG_SEQUENCE`. The runtime provisions the exact catalog version and archive hash, including downgrades. Retained builds with the previous persisted anti-rollback policy still use their original behavior. A new official catalog with older package versions receives the next sequence under the existing local history rules. Increase the client minimum manually only when intended.

### Vercel Dashboard configuration (manual)

Apply these settings to the intended project. The local release and preparation commands never change Dashboard settings.

1. Keep the existing **Settings > Git > Connected Git Repository** connection. The repository's `vercel.json` already sets `git.deploymentEnabled` to `false` for all branches that contain that configuration. This disables automatic Git-triggered deployments for those commits. [Git deployment configuration](https://vercel.com/docs/project-configuration/git-configuration).
2. Under **Settings > Build and Deployment > Ignored Build Step**, select **Don't build anything** as a project-wide safeguard for Git-triggered builds, including branches which have older configuration. This cancels source builds; it complements the repository configuration. A prebuilt CLI upload consumes the local output. Do not bypass the ignored build step by redeploying a Git-based build. [Vercel project settings](https://vercel.com/docs/project-configuration/project-settings), [external deployment workflow](https://vercel.com/docs/git/external-pipelines).
3. Under **Settings > Build and Deployment**, confirm the framework is **Other**, the root directory is the repository root and the fallback build and install commands are empty, consistent with `vercel.json`. The source output directory is `public`, but the prebuilt upload uses `.vercel/output/static`. Empty build commands alone can still produce a deployment from older checked-in files; prevent automatic Git deployments using the preceding settings.
4. Under **Settings > Git > Deploy Hooks**, review hooks and disable their callers if they can create competing Git deployments. Review any other automatic deployment integrations. [Vercel Git settings](https://vercel.com/docs/project-configuration/git-settings).
5. Under **Settings > Environments > Production > Branch Tracking** and **Domains**, confirm the intended production domains and promotion behavior. Keep auto-assignment enabled for the standard manual `--prod` command to serve the new production release immediately. If you choose staged releases instead, use `--prebuilt --prod --skip-domain`, verify the unique deployment URL, then manually promote that staged production deployment. [Production environments](https://vercel.com/docs/deployments/environments), [staged production deployments](https://vercel.com/docs/deployments/promoting-a-deployment).

These settings should be reviewed before the first manual production deployment. Existing queued or externally triggered Git deployments can otherwise compete for the same production domain. The local workflow does not need GitHub Actions or a GitHub Release upload.

### Preview deployments

Automatic Git previews are covered by the same disabled Git deployment and ignored-build settings. For a manual preview on an existing linked project, use the same verified workspace with `vercel deploy --prebuilt --cwd "<prepared workspace>"` (without `--prod`). Confirm the project and its preview domain and deployment protection settings first; Vercel's first deployment of a new project is always production. Use an explicit production prebuilt deployment of the verified workspace or a staged production deployment when promoting an exact build. Promoting a preview through the Dashboard can initiate a production rebuild. [Vercel environments](https://vercel.com/docs/deployments/environments).

### Verify the deployed release

The Build ID and Catalog Release Sequence are exposed in `/build.json` and `/release-manifest.json` on the deployed site. Compare them with the preparation output. From the repository root, independently verify every published file, the release manifest and the homepage against the unique deployment URL, then repeat against the production domain after promotion if desired.

```powershell
npm run release:verify -- <Build ID> --url https://your-deployment.example
```

Use a deployment URL that is accessible to the verifier. A protected preview may require separate authorization before its public bytes can be checked.

Deployment retries can revalidate the same prepared workspace or prepare another copy from the same ready release. Neither operation regenerates types, packages, catalog signatures or Kernel assets. The local release or preparation commands perform no live deployment.
