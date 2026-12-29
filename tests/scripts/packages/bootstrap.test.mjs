import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { buildCandidateFixture } from './candidate-fixture.mjs';
import { isolatedSigningEnvironment } from './test-baseline.mjs';
import { loadProjectConfig } from '../../../scripts/project-config.js';
import { keyFingerprint, readPrivateKey, trustFingerprints, officialPublicKeys } from '../../../scripts/packages/signing-keys.js';
import { readReleaseHistory, atomicWriteJson } from '../../../scripts/release-state.js';
import { verifyPackageArtifacts } from '../../../scripts/packages/verify-artifacts.js';
import { hashTree } from '../../../scripts/release-artifacts.js';
import { hashBytes } from '../../../scripts/packages/catalog-signing.js';

const logs = path.resolve('logs');
async function scratch(t) {
    await fs.mkdir(logs,{recursive:true});
    const directory=await fs.mkdtemp(path.join(logs,'bootstrap-regression-'));
    t.after(async()=>{if(path.dirname(directory)===logs) await fs.rm(directory,{recursive:true,force:true});});
    return directory;
}

test('configuration resolves from project root, respects precedence and protects official paths', async t => {
    const root=await scratch(t);
    await fs.writeFile(path.join(root, '.env'), 'WINBOWS_SYSTEM_PRIVATE_KEY_PATH=keys/system.pem\nWINBOWS_CATALOG_PRIVATE_KEY_PATH=keys/catalog.pem\n');
    await fs.writeFile(path.join(root, '.env.local'), 'WINBOWS_SYSTEM_PRIVATE_KEY_PATH=keys/override/system.pem\nWINBOWS_CATALOG_PRIVATE_KEY_PATH=keys/override/catalog.pem\n');
    const config = loadProjectConfig({ root, env: { WINBOWS_SYSTEM_PRIVATE_KEY_PATH: 'keys/override.pem' } });
    assert.equal(config.systemPrivateKey, path.join(root, 'keys/override.pem'));
    assert.equal(config.catalogPrivateKey, path.join(root, 'keys/override/catalog.pem'));
    assert.equal(config.historyFile, path.join(root, 'keys/catalog-release-history.json'));
    assert.equal(config.lockFile, path.join(root, 'keys/official-release.lock'));
    assert.equal(config.releaseRoot, path.join(root, 'dev/releases'));
    assert.equal(config.candidateRoot, path.join(root, 'dev/packages'));
    assert.throws(() => loadProjectConfig({ root, env: { WINBOWS_SYSTEM_PRIVATE_KEY_PATH: 'public/hidden.pem' } }), /under keys/);
    assert.throws(() => loadProjectConfig({ root, env: { WINBOWS_SYSTEM_PRIVATE_KEY_PATH: 'keys/override/catalog.pem' } }), /distinct/);
    assert.throws(() => loadProjectConfig({ root, env: { WINBOWS_SYSTEM_PRIVATE_KEY_PATH: 'keys/catalog-release-history.json' } }), /distinct/);
});

async function generatorFixture(t) {
    const root = await scratch(t);
    for (const file of ['scripts/generate-package-key.js', 'scripts/project-config.js', 'scripts/packages/signing-keys.js',
        'src/shared/packages/system-key.js', 'src/shared/packages/catalog-key.js', '.env']) {
        const target = path.join(root, file);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(file, target);
    }
    await fs.writeFile(path.join(root, 'package.json'), '{"type":"module"}');
    const run = (args, input = '', preload) => spawnSync(process.execPath, [
        ...(preload ? ['--import', 'data:text/javascript,' + encodeURIComponent(preload)] : []),
        'scripts/generate-package-key.js', ...args
    ], { cwd: root, env: isolatedSigningEnvironment(), input, encoding: 'utf8', timeout: 10000 });
    return { root, run };
}

async function verifyPair(privatePath, publicPath) {
    const pem = await fs.readFile(publicPath, 'utf8');
    readPrivateKey(privatePath, pem);
    if (process.platform !== 'win32') assert.equal((await fs.stat(privatePath)).mode & 0o777, 0o600);
    return keyFingerprint(pem);
}

test('generator uses configured paths and requires exact single or combined replacement phrases', async t => {
    const { root, run } = await generatorFixture(t);
    await fs.writeFile(path.join(root, '.env.local'), 'WINBOWS_SYSTEM_PRIVATE_KEY_PATH=keys/alpha-private.pem\nWINBOWS_CATALOG_PRIVATE_KEY_PATH=keys/catalog/beta.pem\n');
    const system = [path.join(root, 'keys/alpha-private.pem'), path.join(root, 'keys/alpha-public.pem')];
    const catalog = [path.join(root, 'keys/catalog/beta.pem'), path.join(root, 'keys/catalog/beta-public.pem')];
    const first = run([]);
    assert.equal(first.status, 0, first.stderr);
    const systemFingerprint = await verifyPair(...system);
    const before = await fs.readFile(system[0]);
    for (const input of ['', 'y\n', 'replace system key \n', 'Replace system key\n', 'replace all signing keys\n']) {
        const cancelled = run(['--all'], input);
        assert.notEqual(cancelled.status, 0);
        assert.match(cancelled.stdout, /replace system key/);
        assert.ok(cancelled.stdout.includes(systemFingerprint));
        assert.doesNotMatch(cancelled.stdout + cancelled.stderr, /BEGIN PRIVATE KEY/);
        assert.deepEqual(await fs.readFile(system[0]), before);
        await assert.rejects(fs.access(catalog[0]), { code: 'ENOENT' });
    }
    assert.equal(run(['--all'], 'replace system key\n').status, 0);
    const newSystem = await verifyPair(...system);
    const newCatalog = await verifyPair(...catalog);
    assert.notEqual(newSystem, systemFingerprint);
    assert.notEqual(newSystem, newCatalog);
    assert.notEqual(run(['--catalog'], 'replace system key\n').status, 0);
    assert.equal(run(['--catalog'], 'replace catalog key\n').status, 0);
    assert.equal(await verifyPair(...system), newSystem);
    const replacedCatalog = await verifyPair(...catalog);
    assert.notEqual(replacedCatalog, newCatalog);
    assert.notEqual(run(['--all'], 'replace system key\nreplace catalog key\n').status, 0);
    assert.equal(await verifyPair(...system), newSystem);
    assert.equal(await verifyPair(...catalog), replacedCatalog);
    assert.equal(run(['--all'], 'replace all signing keys\r\n').status, 0);
    assert.notEqual(await verifyPair(...system), newSystem);
    assert.notEqual(await verifyPair(...catalog), replacedCatalog);
});

test('generator warns before repairing incomplete, invalid or mismatched pairs and protects pinned keys', async t => {
    const { root, run } = await generatorFixture(t);
    const system = ['private', 'public'].map(type => path.join(root, 'keys/winbows-system-' + type + '.pem'));
    const catalog = ['private', 'public'].map(type => path.join(root, 'keys/winbows-catalog-' + type + '.pem'));
    assert.equal(run(['--all']).status, 0);
    for (const [file, content, warning] of [
        [system[0], null, /Incomplete system/],
        [system[1], null, /Incomplete system/],
        [system[0], 'invalid', /Invalid system/],
        [system[1], generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }), /Mismatched system/]
    ]) {
        if (content === null) await fs.unlink(file);
        else await fs.writeFile(file, content);
        const result = run([]);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, warning);
        if (content === null) await assert.rejects(fs.access(file), { code: 'ENOENT' });
        else assert.equal(await fs.readFile(file, 'utf8'), content);
        assert.equal(run([], 'replace system key\n').status, 0);
        await verifyPair(...system);
    }
    await fs.copyFile(catalog[1], system[1]);
    assert.match(run(['--all'], 'replace all signing keys\n').stderr, /independent/);
    await fs.writeFile(system[1], officialPublicKeys.packagePublicKey);
    assert.match(run(['--all'], 'replace all signing keys\n').stderr, /official signing key/);
    assert.equal(await fs.readFile(system[1], 'utf8'), officialPublicKeys.packagePublicKey);
    await fs.writeFile(path.join(root, '.env.local'), 'WINBOWS_SYSTEM_PRIVATE_KEY_PATH=keys/winbows-catalog-public.pem\n');
    assert.match(run(['--all']).stderr, /distinct/);
});

test('replacement rolls back failed writes and retains the previous pair after interruption', async t => {
    const { root, run } = await generatorFixture(t);
    const privatePath = path.join(root, 'keys/winbows-system-private.pem');
    const publicPath = path.join(root, 'keys/winbows-system-public.pem');
    assert.equal(run([]).status, 0);
    const original = await verifyPair(privatePath, publicPath);
    const fault = 'import fs from "node:fs/promises"; const rename=fs.rename; let count=0; fs.rename=async (...args)=>{if(++count===2) throw new Error("injected rename failure"); return rename(...args);};';
    assert.match(run([], 'replace system key\n', fault).stderr, /injected rename failure/);
    assert.equal(await verifyPair(privatePath, publicPath), original);
    const stop = 'import fs from "node:fs/promises"; const rename=fs.rename; fs.rename=async (...args)=>{await rename(...args); process.exit(70);};';
    assert.equal(run([], 'replace system key\n', stop).status, 70);
    const backup = path.join(root, 'keys/.winbows-system-private.pem.generating');
    assert.equal(await verifyPair(path.join(backup, 'winbows-system-private.pem.previous'), path.join(backup, 'winbows-system-public.pem.previous')), original);
    assert.notEqual(run([], 'replace system key\n').status, 0);
    assert.equal(await verifyPair(path.join(backup, 'winbows-system-private.pem.previous'), path.join(backup, 'winbows-system-public.pem.previous')), original);
});

test('local bootstrap initializes, recovers and selectively updates a complete signed snapshot', async t => {
    const fixture=await buildCandidateFixture(await scratch(t));
    const {config,publicKeys,packages}=fixture;
    const keys=trustFingerprints(publicKeys);
    const history=()=>readReleaseHistory(config.historyFile,publicKeys.catalogPublicKey,keys);
    let state=await history();
    assert.equal(state.catalogs[0].releaseSequence,1);
    assert.deepEqual(state.trustRoot,keys);
    assert.equal((await verifyPackageArtifacts(packages,publicKeys)).length,12);
    await assert.rejects(verifyPackageArtifacts(packages,officialPublicKeys),/signature/);
    await assert.rejects(readReleaseHistory(config.historyFile,publicKeys.catalogPublicKey,{...keys,systemKeyFingerprint:'a'.repeat(64)}),/trust root/);
    assert.throws(()=>readPrivateKey(config.systemPrivateKey,publicKeys.catalogPublicKey),/does not match/);
    const env=isolatedSigningEnvironment();
    const run=(args,extra={})=>spawnSync(process.execPath,args,{cwd:fixture.fixture,env:{...env,...extra},encoding:'utf8'});
    const generated=run(['scripts/generate-package-key.js','--all']);
    assert.notEqual(generated.status, 0);
    assert.match(generated.stdout, /replace all signing keys/);
    assert.equal(await verifyPair(config.systemPrivateKey, fixture.systemKeyPath), keys.systemKeyFingerprint);
    assert.equal(await verifyPair(config.catalogPrivateKey, fixture.catalogKeyPath), keys.catalogKeyFingerprint);
    const signing = await import(pathToFileURL(path.join(fixture.fixture, 'scripts/packages/signing-keys.js')).href);
    assert.deepEqual(trustFingerprints(signing.readPublicKeys()), keys);
    const generatedPublic = await fs.readFile(fixture.systemKeyPath);
    await fs.rename(fixture.systemKeyPath, fixture.systemKeyPath + '.backup');
    assert.match(run(['scripts/generate-package-key.js', '--all']).stderr, /Incomplete system/);
    await fs.rename(fixture.systemKeyPath + '.backup', fixture.systemKeyPath);
    assert.deepEqual(await fs.readFile(fixture.systemKeyPath), generatedPublic);
    for (const script of ['release.js', 'release-packages.js', 'verify-release.js', 'prepare-vercel.js']) {
        const result = run(['scripts/' + script]);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /Official public key pin mismatch/);
    }
    const catalogSource = path.join(fixture.fixture, 'src/shared/packages/catalog-key.js');
    const systemSource = path.join(fixture.fixture, 'src/shared/packages/system-key.js');
    const forkCatalog = await fs.readFile(catalogSource, 'utf8');
    const forkSystem = await fs.readFile(systemSource, 'utf8');
    for (const [file, original, constant, mismatch] of [
        [catalogSource, forkCatalog, 'SYSTEM_CATALOG_PUBLIC_KEY', 'packagePublicKey'],
        [systemSource, forkSystem, 'SYSTEM_PACKAGE_PUBLIC_KEY', 'catalogPublicKey']
    ]) {
        await fs.writeFile(file, original.replace(new RegExp('export const ' + constant + ' = .*;'), 'export const ' + constant + ' = OFFICIAL_' + constant + ';'));
        const result = run(['scripts/release.js']);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, new RegExp('Official public key pin mismatch: ' + mismatch));
        await fs.writeFile(file, original);
    }
    assert.deepEqual(await history(), state);
    const {bootstrapPackages}=await import(pathToFileURL(path.join(fixture.fixture,'scripts/packages/bootstrap.js')).href);
    const {withReleaseLock}=await import(pathToFileURL(path.join(fixture.fixture,'scripts/release-state.js')).href);
    const bootstrap=packageName=>withReleaseLock(owner=>bootstrapPackages(owner,{config,packageName}),config.lockFile);
    const snapshot=path.join(config.releaseRoot,'packages',state.latestPackageArtifact);
    const pending=path.join(config.releaseRoot,'packages/pending-first-recovery');
    await fs.cp(snapshot,pending,{recursive:true});
    await atomicWriteJson(config.historyFile,{...state,latestPackageArtifact:null,pending:{candidate:path.basename(pending),artifact:state.latestPackageArtifact,catalog:state.catalogs[0]}});
    await bootstrap();
    state=await history();
    assert.equal(state.catalogs.length,1);
    assert.equal(state.pending,undefined);
    // Re-create a durable directory exchange interrupted after moving the old tree.
    const activation=path.join(config.releaseRoot,'activation');
    await fs.mkdir(activation);
    await fs.cp(snapshot,path.join(activation,'next'),{recursive:true});
    const previousHash=hashBytes(Buffer.from(JSON.stringify(await hashTree(packages))));
    await atomicWriteJson(path.join(activation,'plan.json'),{schemaVersion:1,artifact:state.latestPackageArtifact,previousHash});
    await fs.rename(packages,path.join(activation,'previous'));
    await bootstrap();
    await assert.rejects(fs.access(activation),{code:'ENOENT'});
    const unchanged=await hashTree(path.join(packages,'Microhard.Winbows.CommandPrompt'));
    await fs.appendFile(path.join(fixture.fixture,'src/packages/system-apps/Microhard.Winbows.Info/app.wrt'),'\n// isolated selective bootstrap');
    await bootstrap('Microhard.Winbows.Info');
    const changed=await history();
    assert.equal(changed.catalogs.at(-1).releaseSequence,2);
    assert.deepEqual(await hashTree(path.join(packages,'Microhard.Winbows.CommandPrompt')),unchanged);
    await bootstrap('Microhard.Winbows.Info');
    assert.deepEqual(await history(),changed);
    const foreign=generateKeyPairSync('ed25519');
    await assert.rejects(verifyPackageArtifacts(packages,{...publicKeys,catalogPublicKey:foreign.publicKey}),/signature/);
    const original = await fs.readFile(config.historyFile);
    await fs.rename(config.historyFile, config.historyFile + '.backup');
    await assert.rejects(bootstrap(), /Existing release artifacts/);
    await assert.rejects(fs.access(config.historyFile), { code: 'ENOENT' });
    await fs.rename(config.historyFile + '.backup', config.historyFile);
    assert.deepEqual(await fs.readFile(config.historyFile), original);
    assert.deepEqual(await history(), changed);
});
