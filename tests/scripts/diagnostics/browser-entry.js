import '../../../src/os/startup/boot.js';
import ModuleManager from '../../../src/os/moduleManager.js';
import { verifySystemPackageCatalog } from '../../../src/os/packages/systemPackageCatalog.ts';
import Logger, { WinbowsDebugLog } from '../../../src/os/runtime/logger.js';

window.diagnosticsTest = {
    navigation: new URL(location.href).searchParams.get('diagnostics'),
    log: () => WinbowsDebugLog.toNDJSON(),
    install: async (url, catalog) => {
        try {
            const { packages } = await verifySystemPackageCatalog(catalog);
            const release = packages.find(entry => entry.name === 'Microhard.Winbows.CommandPrompt');
            const result = await ModuleManager.get('PackageManager').install(url, undefined, release);
            return { name: result.name, version: result.version };
        } catch (error) {
            return { error: error.message };
        }
    },
    checkData: async () => {
        const fs = ModuleManager.get('fs');
        const name = 'C:/diagnostic-persistence-fixture';
        if (await fs.exists(name)) return await fs.readFile(name, 'utf8') === 'persisted';
        await fs.writeFile(name, 'persisted', 'utf8');
        return false;
    },
    failScript: async () => {
        const launcher = ModuleManager.get('WRTLauncher');
        return (await launcher.executeSource({ code: 'throw new Error("USER_CONTENT_MARKER");' })).exitCode;
    },
    serializeAndFill: () => {
        const logger = new Logger({ module: 'DiagnosticTest' });
        for (let i = 0; i < 1600; i++) logger.debug('retention-fixture', i);
        const cause = new TypeError('inner error');
        const error = new AggregateError([cause], 'sample exception', { cause });
        error.context = { error, token: 'SECRET_MARKER' };
        logger.debug(error);
        return WinbowsDebugLog.toNDJSON();
    },
    fillByBytes: () => {
        const logger = new Logger({ module: 'DiagnosticTest' });
        const text = 'x'.repeat(4000);
        for (let i = 0; i < 350; i++) logger.debug(text);
        const exported = WinbowsDebugLog.toNDJSON();
        const session = JSON.parse(JSON.parse(exported.split('\n', 2)[1]).args[0]);
        return { bytes: new TextEncoder().encode(exported).byteLength, retention: session.retention };
    }
};
