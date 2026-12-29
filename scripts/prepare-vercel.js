import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { projectRoot, releaseRoot, atomicWriteJson, renameReleaseArtifact } from "./release-state.js";
import { hashTree } from "./release-artifacts.js";
import { getLatestReleaseId, loadVerifiedReadyRelease } from "./verify-release.js";
import { hashBytes } from "./packages/catalog-signing.js";
import { loadProjectConfig } from "./project-config.js";
import { officialPublicKeys, requireOfficialPins } from "./packages/signing-keys.js";

async function readOptionalJson(file) {
    try { return JSON.parse(await fs.readFile(file, "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
}

function normalizeProject(projectId, orgId, name) {
    if (typeof projectId !== "string" || !projectId.trim() || typeof orgId !== "string" || !orgId.trim()) {
        throw new Error("Vercel project link is incomplete. Link the intended project locally first.");
    }
    return { projectId, orgId, ...(typeof name === "string" && name.trim() ? { projectName: name } : {}) };
}

/** Support both single-directory and Git repository project links written by Vercel CLI. */
export async function readLocalVercelProject(repo = projectRoot, env = process.env) {
    const direct = await readOptionalJson(path.join(repo, ".vercel", "project.json"));
    let project, source;
    if (direct?.projectId !== undefined || direct?.orgId !== undefined) {
        project = normalizeProject(direct.projectId, direct.orgId, direct.projectName);
        source = "project.json";
    } else {
        const link = await readOptionalJson(path.join(repo, ".vercel", "repo.json"));
        const matches = Array.isArray(link?.projects) ? link.projects.filter(entry =>
            typeof entry?.directory === "string" && path.resolve(repo, entry.directory) === path.resolve(repo)) : [];
        if (matches.length !== 1) {
            throw new Error("No unambiguous local Vercel project link. Run vercel link --project <project> --scope <team> from the repository root first.");
        }
        const entry = matches[0];
        project = normalizeProject(entry.id, entry.orgId ?? link.orgId, entry.name);
        source = "repo.json";
    }
    const envProject = env.VERCEL_PROJECT_ID ?? env.NOW_PROJECT_ID;
    const envOrg = env.VERCEL_ORG_ID ?? env.NOW_ORG_ID;
    if ((envProject || envOrg) && (envProject !== project.projectId || envOrg !== project.orgId)) {
        throw new Error("Vercel environment project overrides conflict with the local project link. Clear them before preparing or deploying.");
    }
    return { project, source };
}

async function readReleaseConfig(release, repo) {
    const bytes = await fs.readFile(path.join(release.directory, "vercel-config.json"));
    const config = JSON.parse(bytes.toString("utf8"));
    if (config?.version !== 3 || !Array.isArray(config.routes) || !isDeepStrictEqual(config, { version: 3, routes: config.routes })) {
        throw new Error("Invalid prebuilt routing configuration");
    }
    const sha256 = hashBytes(bytes);
    if (release.status.vercelConfigSha256 !== undefined) {
        if (sha256 !== release.status.vercelConfigSha256) throw new Error("Release routing configuration hash mismatch");
    } else {
        // Earlier ready snapshots did not record this hash. They can still be
        // prepared when their static routing agrees with the repository config.
        const local = JSON.parse(await fs.readFile(path.join(repo, "vercel.json"), "utf8"));
        if (!isDeepStrictEqual(config, { version: 3, routes: local.routes })) {
            throw new Error("Legacy release routing configuration differs from vercel.json. Create a new official release.");
        }
    }
    return { bytes, sha256 };
}

function preparationRecord(release, config, project) {
    return { schemaVersion: 1, buildId: release.buildId, catalogReleaseSequence: release.manifest.catalogReleaseSequence,
        catalogSha256: release.manifest.catalogSha256, vercelConfigSha256: config.sha256, projectId: project.projectId, orgId: project.orgId,
        ...(release.manifest.trustRoot && { trustRoot: release.manifest.trustRoot }) };
}

async function verifyOutput(output, release, config) {
    if (!(await fs.lstat(output)).isDirectory()) throw new Error("Vercel output is not a local directory");
    const entries = await fs.readdir(output, { withFileTypes: true });
    if (entries.length !== 2 || !entries.some(entry => entry.name === "config.json" && entry.isFile()) ||
        !entries.some(entry => entry.name === "static" && entry.isDirectory())) {
        throw new Error("Invalid Vercel output. Expected only config.json and the static directory.");
    }
    if (!(await fs.readFile(path.join(output, "config.json"))).equals(config.bytes)) throw new Error("Prepared Vercel routing configuration differs from the release");
    if (!isDeepStrictEqual(release.files, await hashTree(path.join(output, "static")))) {
        throw new Error("Vercel static artifacts differ from the official release");
    }
}

async function printPreparation(workspace, release, link, repo, explicitBuildId) {
    const { project, source } = link;
    console.log(`Release Build ID: ${release.buildId}`);
    console.log(`Catalog Release Sequence: ${release.manifest.catalogReleaseSequence}`);
    console.log(`Artifact verification: PASSED (${release.files.length} public files, release ZIP, routing and project link)`);
    console.log(`Prepared workspace: ${workspace}`);
    console.log(`Vercel project association: ${project.projectName ?? project.projectId} (${source}, locally linked)`);
    console.log(`Vercel project ID: ${project.projectId}`);
    const rootOutput = path.join(repo, ".vercel", "output");
    try {
        if ((await fs.stat(rootOutput)).isDirectory()) {
            const rootBuild = await readOptionalJson(path.join(rootOutput, "static", "build.json")).catch(() => undefined);
            const id = typeof rootBuild?.build_id === "string" && /^[a-f0-9]{16}$/.test(rootBuild.build_id) ? ` (Build ID ${rootBuild.build_id})` : " (unverified Build ID)";
            console.log(`The repository root has a separate .vercel/output${id}. Use the prepared workspace shown here.`);
        }
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    console.log(`Recheck before a delayed deployment: npm run deploy:prepare-vercel -- --verify "${workspace}"${explicitBuildId ? ` ${release.buildId}` : ""}`);
    console.log(`Deploy manually: vercel deploy --prebuilt --prod --cwd "${workspace}"`);
}

export async function prepareVercel(buildId, { repo = projectRoot, root = releaseRoot, env = process.env, publicKeys = officialPublicKeys } = {}) {
    const release = await loadVerifiedReadyRelease(buildId, root, publicKeys);
    const config = await readReleaseConfig(release, repo);
    const link = await readLocalVercelProject(repo, env);
    const parent = path.join(root, "vercel");
    await fs.mkdir(parent, { recursive: true });
    const workspace = await fs.mkdtemp(path.join(parent, `${release.buildId}-`));
    const vercelDir = path.join(workspace, ".vercel");
    const pendingOutput = path.join(vercelDir, "output.pending");
    await fs.mkdir(pendingOutput, { recursive: true });
    await fs.cp(release.publicDir, path.join(pendingOutput, "static"), { recursive: true, force: false, errorOnExist: true });
    await fs.writeFile(path.join(pendingOutput, "config.json"), config.bytes, { flag: "wx" });
    await verifyOutput(pendingOutput, release, config);

    // Publish the CLI's deployable directory only after the snapshot, output,
    // selected Build ID and local project link have all been checked.
    if (!buildId && await getLatestReleaseId(root) !== release.buildId) throw new Error("The latest official release changed during preparation. Prepare again.");
    const currentLink = await readLocalVercelProject(repo, env);
    if (!isDeepStrictEqual(link.project, currentLink.project)) throw new Error("The Vercel project link changed during preparation. Prepare again.");
    await atomicWriteJson(path.join(vercelDir, "project.json"), link.project);
    await atomicWriteJson(path.join(workspace, "prepared-release.json"), preparationRecord(release, config, link.project));
    await renameReleaseArtifact(pendingOutput, path.join(vercelDir, "output"));
    await printPreparation(workspace, release, link, repo, buildId);
    return workspace;
}

/** Revalidate an existing workspace without rebuilding, repairing or deploying it. */
export async function verifyPreparedVercel(workspace, buildId, { repo = projectRoot, root = releaseRoot, env = process.env, publicKeys = officialPublicKeys } = {}) {
    if (!workspace) throw new Error("A prepared Vercel workspace path is required");
    workspace = path.resolve(workspace);
    const parent = path.resolve(root, "vercel");
    const stat = await fs.lstat(workspace).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (path.dirname(workspace) !== parent || !stat?.isDirectory() ||
        path.dirname(await fs.realpath(workspace)) !== await fs.realpath(parent)) throw new Error("Invalid prepared Vercel workspace path");
    const record = await readOptionalJson(path.join(workspace, "prepared-release.json"));
    if (!record) throw new Error("Missing verified Vercel preparation record. Prepare the release again.");
    const selected = buildId ?? await getLatestReleaseId(root);
    if (record.buildId !== selected) throw new Error(`Stale Vercel workspace. Selected release is ${selected}. Prepare it again.`);
    const release = await loadVerifiedReadyRelease(selected, root, publicKeys);
    const config = await readReleaseConfig(release, repo);
    const link = await readLocalVercelProject(repo, env);
    if (!isDeepStrictEqual(record, preparationRecord(release, config, link.project))) throw new Error("Prepared workspace metadata does not match the release and local Vercel project");
    const vercelDir = path.join(workspace, ".vercel");
    if (!(await fs.lstat(vercelDir)).isDirectory()) throw new Error("Invalid prepared .vercel directory");
    const workspaceLink = await readOptionalJson(path.join(vercelDir, "project.json"));
    if (workspaceLink?.projectId !== link.project.projectId || workspaceLink?.orgId !== link.project.orgId) throw new Error("Prepared workspace Vercel project link differs from the local link");
    await verifyOutput(path.join(vercelDir, "output"), release, config);
    if (!buildId && await getLatestReleaseId(root) !== release.buildId) throw new Error("The latest official release changed during verification. Prepare again.");
    await printPreparation(workspace, release, link, repo, buildId);
    return workspace;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    try {
        const config = loadProjectConfig();
        const options = { root: config.releaseRoot, publicKeys: requireOfficialPins(),
            env: { VERCEL_PROJECT_ID: config.vercelProjectId, VERCEL_ORG_ID: config.vercelOrgId } };
        const args = process.argv.slice(2);
        if (args[0] === "--verify" && args.length >= 2 && args.length <= 3) await verifyPreparedVercel(args[1], args[2], options);
        else if (args.length <= 1 && !args[0]?.startsWith("--")) await prepareVercel(args[0], options);
        else throw new Error("Usage: npm run deploy:prepare-vercel [-- <Build ID> | --verify <workspace> [<Build ID>]]");
    } catch (error) { console.error(error.message); process.exitCode = 1; }
}
