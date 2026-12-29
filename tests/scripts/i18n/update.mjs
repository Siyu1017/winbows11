import assert from "node:assert/strict";

export async function testWinbowsUpdate({ build, nextBuild, remote, url, navigate, waitFor, evaluate, request }) {
    const settings = `Array.from(document.querySelectorAll('.browser-window-content'))
        .map(host => host.shadowRoot).find(root => root?.querySelector('.app-sidebar'))`;
    const status = index => `(${settings})?.querySelectorAll('.setting-item-description')[${index}]?.textContent`;
    const action = index => `(${settings})?.querySelectorAll('.setting-button')[${index}]`;
    const wait = (condition, name) => waitFor(() => evaluate(condition).catch(() => false), name);
    const click = index => evaluate(`${action(index)}.click()`);
    const local = "localStorage.getItem('WINBOWS_BUILD_ID')";
    const system = "updateFixture.system";
    const paths = metadata => metadata.table.filter(path => path.startsWith('C:/Winbows/'));

    async function openSettings() {
        await wait("window.updateFixture && document.querySelector('.winbows-loading:not(.active)')", "desktop");
        await evaluate("document.querySelector('.lock-screen-signin-button').click()");
        await evaluate("updateFixture.open()");
        await wait(`!!${action(0)} && !${action(0)}.disabled`, "Winbows Update");
    }

    async function checkResources(metadata, missing) {
        const expected = paths(metadata);
        await evaluate("window.finishCheck = updateFixture.instrument()");
        await click(2);
        await wait(`!${action(2)}.disabled`, "resource check");
        const result = await evaluate("finishCheck()");
        assert.deepEqual(result.stats.sort(), expected.sort());
        assert.deepEqual(result.calls, { contents: 0, writes: 0, network: 0, hashes: 0 });
        assert.match(await evaluate(status(1)), new RegExp(`${expected.length - missing} of ${expected.length} files present. ${missing} missing`));
        console.log(`Checked ${expected.length} system paths, ${missing} missing, ${result.elapsed.toFixed(1)} ms`);
    }

    await navigate(url + '?no-devtool&test=one%20two#settings');
    await wait("!!document.querySelector('.confirm-button.outline')", "first install prompt");
    assert.equal(remote.requests, 0);
    await evaluate("document.querySelector('.confirm-button.outline').click()");
    await openSettings();
    assert.equal(await evaluate(local), null);
    assert.equal(await evaluate(status(0)), 'Winbows 已是最新版本。');
    assert.equal(await evaluate(`${action(1)}.hidden`), true);
    assert.equal(remote.requests, 1);
    await evaluate(`${system}.language.setLocale('en-US')`);
    await wait(`${status(0)} === 'Winbows is up to date.'`, "live translation");
    assert.equal(remote.requests, 1);
    remote.id = null;
    await evaluate(`${action(0)}.click(); ${action(0)}.click()`);
    await wait(`${status(0)}.includes('Could not check for updates')`, "failed check");
    assert.equal(remote.requests, 2);
    await request('Network.enable');
    const network = offline => request('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await network(true);
    await wait('!navigator.onLine', 'offline');
    await click(0);
    await wait(`${status(0)}.includes('offline')`, "offline status");
    assert.equal(remote.requests, 2);
    await network(false);
    await wait('navigator.onLine', 'online');
    remote.id = nextBuild.build_id;
    await click(0);
    await wait(`${status(0)}.includes('${nextBuild.build_id}') && !${action(1)}.hidden`, "different build");
    assert.equal(await evaluate(`${system}.information.buildId`), build.build_id);
    const current = await evaluate(`${system}.storage.checkSystemResources()`);
    await checkResources(build, current.missing);
    console.log('Refuse, live localization, manual checks, offline and different build passed');

    await evaluate("window.confirm = message => { window.warning = message; return false; }");
    await click(1);
    assert.match(await evaluate("window.warning"), /restart/);
    await evaluate("window.confirm = () => true");
    await click(1);
    await wait("!!document.querySelector('.confirm-button:not(.outline)')", "normal update flow");
    assert.equal(await evaluate(local), null);
    remote.downloads.length = 0;
    await evaluate("document.querySelector('.confirm-button:not(.outline)').click()");
    await openSettings();
    assert.equal(await evaluate(local), nextBuild.build_id);
    assert.deepEqual(remote.downloads, nextBuild.table);
    await checkResources(nextBuild, 0);
    await evaluate(`${system}.language.setLocale('zh-TW')`);
    await wait(`${status(1)}.includes('缺少 0 個') && ${action(3)}.textContent === '重新安裝系統資源'`, "translated resource count");
    await evaluate(`${system}.language.setLocale('en-US')`);

    const missing = 'C:/Winbows/Web/Wallpaper/img50.jpg';
    const user = "C:/Users/Admin/Documents/sdk-v1/examples/calculator.wrt";
    const saved = "C:/Users/Admin/Documents/sdk-v1/examples/zip-folder.wrt";
    await evaluate(`(async () => {
        const { fs } = updateFixture;
        await fs.unlink('${user}');
        await fs.writeFile('${saved}', 'Edited');
        await fs.writeFile('C:/Winbows/my-file.txt', 'Extra');
    })()`);
    await checkResources(nextBuild, 0);
    await evaluate(`updateFixture.fs.unlink('${missing}')`);
    await network(true);
    await wait('!navigator.onLine', 'offline resource check');
    await checkResources(nextBuild, 1);
    assert.match(await evaluate(status(1)), /Reinstall/);
    await evaluate(`updateFixture.fs.mkdir('${missing}')`);
    await checkResources(nextBuild, 1);
    await evaluate(`updateFixture.fs.rmdir('${missing}')`);
    await network(false);
    await wait('navigator.onLine', 'online again');
    await evaluate(`(() => {
        const fs = updateFixture.fs;
        const stat = fs.stat;
        fs.stat = () => { fs.stat = stat; throw new Error('Access denied'); };
    })()`);
    await click(2);
    await wait(`${status(1)}.includes('Could not check system resources')`, "access error");
    console.log('User file exclusion, offline missing file, wrong type and access error passed');

    await evaluate("window.confirm = message => { window.warning = message; return false; }");
    await click(3);
    assert.match(await evaluate('window.warning'), /restart.*all installation resources/);
    await evaluate("window.confirm = () => true");
    remote.downloads.length = 0;
    await click(3);
    await wait("!!document.querySelector('.install-window')", "forced installation");
    assert.equal(await evaluate("!!document.querySelector('.confirm')"), false);
    await wait("window.updateFixture && document.querySelector('.winbows-loading:not(.active)')", "reinstalled desktop");
    assert.deepEqual(remote.downloads, nextBuild.table);
    assert.equal(await evaluate(local), nextBuild.build_id);
    assert.equal(await evaluate('location.search + location.hash'), '?no-devtool&test=one%20two#settings');
    assert.equal(await evaluate(`updateFixture.fs.readFile('${saved}', 'utf8')`), 'Edited');
    assert.equal(await evaluate(`updateFixture.fs.exists('${user}')`), true);
    assert.equal(await evaluate(`updateFixture.fs.exists('${missing}')`), true);
    assert.equal(await evaluate(`${system}.storage.checkSystemResources().then(result => result.missing)`), 0);
    remote.downloads.length = 0;
    await navigate(url + '?reinstall&skip-installation&bypass-installation&no-devtool&test=one%20two#settings');
    await wait("window.updateFixture && document.querySelector('.winbows-loading:not(.active)')", "URL conflict");
    assert.deepEqual(remote.downloads, nextBuild.table);
    assert.equal(await evaluate('location.search + location.hash'), '?no-devtool&test=one%20two#settings');
    remote.downloads.length = 0;
    const before = await evaluate('performance.timeOrigin');
    await evaluate('location.reload()');
    await wait(`performance.timeOrigin !== ${before} && window.updateFixture && document.querySelector('.winbows-loading:not(.active)')`, "normal reload");
    assert.deepEqual(remote.downloads, []);
    console.log('Full same-build reinstall, user file preservation, one-shot URL and reload passed');
}
