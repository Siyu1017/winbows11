import { IndexedDBDriver } from '../../../src/os/fs/drivers/IndexedDBDriver.ts';
import { FS, VFS } from '../../../src/os/fs/core/vfs.ts';
import { NodeFS } from '../../../src/os/fs/nodeFs.ts';
import { PackageManager } from '../../../src/os/packages/packageManager.ts';
import { getPackageInstallRoot, getPackageReceiptPath, INSTALLATION_JOURNAL } from '../../../src/os/packages/installer.ts';
import { detectSystemPackageMigration, migrateSystemPackages, finalizeSystemPackageMigration } from '../../../src/os/packages/systemPackageMigration.ts';
import { provisionSystemPackages } from '../../../src/os/startup/systemPackageProvisioning.ts';
import { readWRTFileSource } from '../../../src/os/kernel/wrt/wrtFileSource.ts';
import { REQUIRED_SYSTEM_PACKAGE_NAMES } from '../../../src/shared/packages/constants.js';

const command = 'Microhard.Winbows.CommandPrompt';
const commandRoot = getPackageInstallRoot(command,'system');
const commandEntry = `${commandRoot}/app.wrt`;
const sentinel = 'C:/User/TrustRoot/keep.txt';
const programData = 'C:/ProgramData/TrustRoot/keep.txt';

async function withStorage(name, run) {
    const driver = new IndexedDBDriver({id:'C',storeName:name});
    await driver.init();
    try {
        const vfs = new VFS(driver);
        await vfs.init();
        return await run(new NodeFS(new FS(vfs,'C:/','C')));
    } finally { await driver.dispose(); }
}

async function inspect(fs, manager) {
    const valid = await manager.verify(command).then(result=>result.valid,()=>false);
    const executable = await readWRTFileSource(fs,commandEntry,'C:/',name=>manager.openPackage(name)).then(()=>true,()=>false);
    const receipt=JSON.parse(await fs.readFile(getPackageReceiptPath(command),'utf8'));
    return {valid,executable,signature:receipt.package.signature.value,user:await fs.readFile(sentinel,'utf8'),data:await fs.readFile(programData,'utf8'),journal:await fs.exists(INSTALLATION_JOURNAL)};
}

window.seedTrustRoot = name => withStorage(name, async fs => {
    const manager=new PackageManager(fs);
    await manager.initialize();
    await provisionSystemPackages(manager);
    for(const file of [sentinel,programData]) {
        await fs.mkdir(file.slice(0,file.lastIndexOf('/')),{recursive:true});
        await fs.writeFile(file,`keep ${file}`,'utf8');
    }
    return inspect(fs,manager);
});

window.inspectTrustRoot = name => withStorage(name,async fs=>{
    const hadJournal=await fs.exists(INSTALLATION_JOURNAL);
    const manager=new PackageManager(fs);
    await manager.initialize();
    return {...await inspect(fs,manager),hadJournal};
});

window.repairTrustRoot = name => withStorage(name,async fs=>{
    const migration=await detectSystemPackageMigration(fs);
    if(migration) await migrateSystemPackages(fs,migration,()=>{});
    const manager=new PackageManager(fs);
    await manager.initialize();
    let error=null;
    try { await provisionSystemPackages(manager); } catch(failure) { error=failure.message; }
    if(!error) {
        for(const name of REQUIRED_SYSTEM_PACKAGE_NAMES) await manager.requireTrustedSystemPackage(name);
        await finalizeSystemPackageMigration(fs);
    }
    return {...await inspect(fs,manager),error,migrationPending:Boolean(await detectSystemPackageMigration(fs))};
});

function pauseAfter(fs,method,matches) {
    const original=fs[method].bind(fs);
    fs[method]=async (...args)=>{
        const result=await original(...args);
        if(matches(...args)) {
            window.trustInterruptionReached=true;
            await new Promise(()=>{});
        }
        return result;
    };
}

window.interruptTrustRoot = (name,kind) => {
    window.trustInterruptionReached=false;
    window.trustInterruptionError=null;
    withStorage(name,async fs=>{
        const manager=new PackageManager(fs);
        await manager.initialize();
        if(kind==='installation') {
            pauseAfter(fs,'cp',(_source,target)=>target===commandRoot);
            await manager.install(`/packages/${command}/package.json`);
        } else {
            const receiptPath=getPackageReceiptPath(command);
            const receipt=JSON.parse(await fs.readFile(receiptPath,'utf8'));
            receipt.package.signature.payloadVersion=1;
            await fs.writeFile(receiptPath,JSON.stringify(receipt),'utf8');
            const migration=await detectSystemPackageMigration(fs);
            if(!migration) throw new Error('Expected signing migration');
            pauseAfter(fs,'writeFile',target=>target.endsWith('/archive.zip'));
            await migrateSystemPackages(fs,migration,()=>{});
        }
    }).catch(error=>{window.trustInterruptionError=error.message;});
};
