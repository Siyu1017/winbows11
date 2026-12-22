# Local official releases

Winbows11 has independent Kernel and Package build commands. Official release signing takes place on the local signing workstation. The release pipeline produces a verified, immutable static snapshot under `dev/releases/ready/<Build ID>/public`, allowing the existing `public/` working tree and development outputs to remain available.

## Development builds

| Command | Output |
| --- | --- |
| `npm run types:generate-vscode` | `src/packages/apps/Microhard.VisualStudioCode/wrt.d.ts` |
| `npm run packages:build-app` | Candidate archives and indexes in `dev/packages/` |
| `npm run packages:build-app -- <package-name> --watch` | Updated candidate package |
| `npm run build`, `build:prod`, `build:dev`, `build:watch` | Kernel and frontend assets in `public/` |

The declaration bundle reads authoritative `.d.ts` files under `types/wrt/`. It assembles the existing Monaco-compatible declaration format using UTF-16 code-unit order and consistent line endings. No Kernel compilation or release sequence allocation occurs during this step.

The candidate system package index is named `system-packages.candidate.json`. It carries no official release sequence or catalog signature. The development server overlays ordinary application candidates from `dev/packages/` and continues to serve authenticated official system packages from `public/packages/`. Changed system package candidates require an official package release before the production trust policy will accept them.

## First-time history initialization

On the designated signing workstation, initialize the local release history once from the latest existing official catalog and its verified package artifacts.

```powershell
npm run packages:release -- --initialize-history
```

The command validates the current `public/packages/` catalog and all indexed packages. It preserves the catalog sequence and signature. It refuses to overwrite existing history or initialize when retained official release artifacts indicate that history may have been lost.

Securely back up `keys/catalog-release-history.json` together with the existing system and catalog signing keys. This ignored local file is the authoritative sequence history. If it is missing or invalid after initialization, restore the latest backup. Use one designated signing workstation, or transfer its complete history and keys before switching machines. Independent copies of the signing state are outside the guarantees of the local lock.

The pinned catalog and package keys live in `src/shared/packages/`. Signing keys remain local. No deployment artifact contains a private key.

## Official release

```powershell
npm run release:check
npm run release
```

`release:check` runs TypeScript checking, the Package Signing, catalog/release and WRT parser Node regressions, the Package migration/integrity browser suite, and the full-boot WRT stdio regression. It uses local test fixtures and temporary test keys; the workstation needs its locally retained published package and static boot artifacts for these tests. The browser is discovered from the standard Chrome/Edge locations, or supplied with `npm run release:check -- <Chromium executable>`. A failing check stops the command. The official release is a separate, explicit operation.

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

The package operation retains verified snapshots in `dev/releases/packages/`. Catalog sequences are independent of package version numbers. The former `WINBOWS_CATALOG_SEQUENCE` override is unsupported. `WINBOWS_CATALOG_ARCHIVE_ORIGIN` accepts an HTTP(S) CDN base URL, including an optional directory prefix. For example, `https://cdn.example.com/releases/` generates signed archive URLs under `/releases/packages/`. The catalog signs the original metadata and archive locators, identity, version and archive hash. Runtime resolution permits normal redirects and relative locators while verifying the downloaded package against the authenticated catalog.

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

The signing workstation owns release checks, declaration generation, Package Release, Catalog signing, production Kernel compilation and artifact verification. GitHub holds source, branches, commits, tags and release documentation. Vercel serves the static files prepared from the verified local snapshot through Build Output API v3. `dev/releases/`, Vercel's local metadata and signing keys are ignored by Git. The existing tracked `public/` assets are separate from the official ready release output. The legacy GitHub Pages workflow is manual-only and independent of this Vercel process.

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
