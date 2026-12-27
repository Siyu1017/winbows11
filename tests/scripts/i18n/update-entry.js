import "../../../src/os/startup/boot.js";
import ModuleManager from "../../../src/os/moduleManager.js";

const system = ModuleManager.get('System');
const fs = ModuleManager.get('fs');

window.updateFixture = {
    fs,
    system,
    async open() {
        await system.shell.execCommand('settings --path=/update');
    },
    instrument() {
        const stats = [];
        let start, end;
        const originalStat = fs.stat;
        const originalGet = IDBObjectStore.prototype.get;
        const originalPut = IDBObjectStore.prototype.put;
        const originalFetch = window.fetch;
        const originalDigest = SubtleCrypto.prototype.digest;
        const calls = { contents: 0, writes: 0, network: 0, hashes: 0 };
        fs.stat = async function(path) {
            start ??= performance.now();
            stats.push(path);
            try {
                return await originalStat.call(this, path);
            } finally {
                end = performance.now();
            }
        };
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'volume_C' && String(key).startsWith('data:')) calls.contents++;
            return originalGet.call(this, key);
        };
        IDBObjectStore.prototype.put = function(...args) {
            if (this.name === 'volume_C') calls.writes++;
            return originalPut.apply(this, args);
        };
        window.fetch = (...args) => {
            calls.network++;
            return originalFetch(...args);
        };
        SubtleCrypto.prototype.digest = function(...args) {
            calls.hashes++;
            return originalDigest.apply(this, args);
        };
        return () => {
            fs.stat = originalStat;
            IDBObjectStore.prototype.get = originalGet;
            IDBObjectStore.prototype.put = originalPut;
            window.fetch = originalFetch;
            SubtleCrypto.prototype.digest = originalDigest;
            return { stats, calls, elapsed: end - start };
        };
    }
};
