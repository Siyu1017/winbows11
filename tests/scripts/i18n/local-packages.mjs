import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { hashBytes, verifySystemCatalog } from '../../../scripts/packages/catalog-signing.js';
import { verifyPackage } from '../../../scripts/packages/package-signing.js';
import { isolatedSigningEnvironment } from '../packages/test-baseline.mjs';

export async function testLocalPackages({ fixture, publicKeys, url, navigate, waitFor, evaluate }) {
    const name = 'Microhard.Winbows.Settings';
    const source = path.join(fixture, 'src/packages/system-apps', name, 'window.js');
    const run = (...args) => execFileSync(process.execPath, ['scripts/build-packages.js', ...args], {
        cwd: fixture, env: isolatedSigningEnvironment(), encoding: 'utf8'
    });
    const wait = (condition, label) => waitFor(() => evaluate(condition).catch(() => false), label);
    const open = async () => {
        await wait("!!window.updateFixture && !!document.querySelector('.winbows-loading:not(.active)')", 'desktop');
        await evaluate("document.querySelector('.lock-screen-signin-button').click()");
        await evaluate("updateFixture.system.shell.execCommand('store')");
        await wait(`${item}?.querySelector('button')?.textContent === 'Open'`, 'installed Settings');
    };
    const store = `Array.from(document.querySelectorAll('.browser-window-content'))
        .map(host => host.shadowRoot).find(root => root?.querySelector('.store-header'))`;
    const item = `Array.from((${store})?.querySelectorAll('.package-item') ?? [])
        .find(row => row.querySelector('.package-item-name')?.textContent === 'Settings')`;
    const button = `${item}.querySelector('button')`;
    const served = async () => {
        const fetchFile = async file => {
            const response = await fetch(new URL(file, url));
            assert.equal(response.status, 200, file);
            return response;
        };
        const catalog = await (await fetchFile('/packages/system-packages.json')).json();
        verifySystemCatalog(catalog, publicKeys.catalogPublicKey);
        const index = await (await fetchFile('/packages/packages.json')).json();
        const entry = catalog.packages.find(pkg => pkg.name === name);
        const listing = index.packages.find(pkg => pkg.name === name);
        const metadata = await (await fetchFile(entry.url)).json();
        assert.ok(verifyPackage(metadata, publicKeys.packagePublicKey));
        assert.equal(metadata.archive.sha256, entry.archiveSha256);
        assert.equal(listing.archiveSha256, entry.archiveSha256);
        assert.equal(hashBytes(Buffer.from(await (await fetchFile(entry.archiveUrl)).arrayBuffer())), entry.archiveSha256);
        assert.equal(hashBytes(Buffer.from(await (await fetchFile(listing.iconUrl)).arrayBuffer())), metadata.content.files['favicon.ico'].sha256);
        return { sequence: catalog.releaseSequence, version: entry.version, hash: entry.archiveSha256 };
    };

    await navigate(url + '?skip-installation&no-devtool');
    await open();
    const initial = await served();
    const time = await evaluate('performance.timeOrigin');
    const historyFile = path.join(fixture, 'keys/catalog-release-history.json');
    const history = await readFile(historyFile);
    await appendFile(source, "\ndocument.body.dataset.localRevision = 'first';\n");
    run(name);
    assert.deepEqual(await served(), initial);
    run(name, '--local');
    const changed = await served();
    assert.equal(changed.sequence, initial.sequence);
    assert.equal(changed.version, initial.version);
    assert.notEqual(changed.hash, initial.hash);

    await evaluate(`(${store}).querySelector('.store-header button').click()`);
    await wait(`${button}?.textContent === 'Update'`, 'same-version Store update');
    assert.match(await evaluate(`${item}.textContent`), /Update available/);
    await evaluate(`${button}.click()`);
    await wait(`${button}?.textContent === 'Open'`, 'installed update');
    await evaluate(`${button}.click()`);
    await wait("Array.from(document.querySelectorAll('.browser-window-content')).some(host => host.shadowRoot?.querySelector('[data-local-revision=first]'))", 'updated Settings window');
    assert.equal(await evaluate('performance.timeOrigin'), time);
    console.log('Dev Server and Store updated Settings at the same version without reloading');

    await appendFile(source, "\ndocument.body.dataset.localRevision = 'second';\n");
    run(name, '--local');
    const latest = await served();
    const ordinary = 'Microhard.Paint';
    const ordinarySource = path.join(fixture, 'src/packages/apps', ordinary, 'manifest.json');
    const manifest = JSON.parse(await readFile(ordinarySource, 'utf8'));
    run(ordinary);
    await appendFile(path.join(path.dirname(ordinarySource), manifest.entry), '\n// local app update\n');
    run(ordinary, '--local');
    const index = await (await fetch(url + 'packages/packages.json')).json();
    const app = index.packages.find(entry => entry.name === ordinary);
    const localMetadata = JSON.parse(await readFile(path.join(fixture, 'public/packages', ordinary, 'package.json'), 'utf8'));
    const servedMetadata = await (await fetch(new URL(app.url, url))).json();
    assert.deepEqual(servedMetadata, localMetadata);
    assert.equal(app.archiveSha256, localMetadata.archive.sha256);
    assert.deepEqual(await served(), latest);
    console.log('Dev Server served the updated ordinary app over its existing candidate');
    assert.notEqual(latest.hash, changed.hash);
    assert.deepEqual(await readFile(historyFile), history);
    await navigate(url + '?skip-installation&no-devtool');
    await open();
    await evaluate(`${button}.click()`);
    await wait("Array.from(document.querySelectorAll('.browser-window-content')).some(host => host.shadowRoot?.querySelector('[data-local-revision=second]'))", 'provisioned Settings window');
    console.log('Reload provisioned the second local package automatically');
}
