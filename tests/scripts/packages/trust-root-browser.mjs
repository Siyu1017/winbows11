import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import webpack from 'webpack';
import webpackConfig from '../../../webpack.config.js';
import { useTestPublicKeys } from "./test-baseline.mjs";
import { buildCandidateFixture } from './candidate-fixture.mjs';

const directory=path.resolve('tests/scripts/packages');
const scratch=await fs.mkdtemp(path.join(directory,'.trust-root-'));
const executable=process.argv[2]??'chrome';
let browser, server, socket;
const command='Microhard.Winbows.CommandPrompt';

async function waitFor(description,operation) {
    const deadline=Date.now()+60000;
    while(Date.now()<deadline) {
        const result=await operation();
        if(result) return result;
        await delay(100);
    }
    throw new Error(`Timed out waiting for ${description}`);
}

async function build(name) {
    const root=path.join(scratch,name);
    await fs.mkdir(root);
    const fixture=await buildCandidateFixture(root);
    const [kernel]=webpackConfig({BUILD_ID:`trust-root-${name}`,CATALOG_IDENTITY:fixture.identity},{mode:'development'});
    useTestPublicKeys(kernel, root, fixture.publicKeys);
    kernel.mode='development';
    kernel.entry='./tests/scripts/packages/trust-root-entry.js';
    kernel.output.path=path.join(root,'kernel');
    kernel.optimization.minimize=false;
    const compiler=webpack(kernel);
    try {
        await new Promise((resolve,reject)=>compiler.run((error,stats)=>{
            if(error) reject(error);
            else if(stats.hasErrors()) reject(new Error(stats.toString({all:false,errors:true})));
            else resolve();
        }));
    } finally { await new Promise(resolve=>compiler.close(resolve)); }
    const metadata=JSON.parse(await fs.readFile(path.join(fixture.packages,command,'package.json'),'utf8'));
    return {...fixture,kernel:kernel.output.path,signature:metadata.signature.value};
}

try {
    const a=await build('a');
    const b=await build('b');
    assert.notEqual(a.signature,b.signature);
    let current=a, unavailable=false, catalogUnavailable=false;
    const app=express();
    app.use((req,res,next)=>{res.set('Cache-Control','no-store');next();});
    app.get('/',(_req,res)=>res.send('<!doctype html><title>Trust root regression</title><body><script src="/kernel.js"></script></body>'));
    app.get('/packages/system-packages.json',(_req,res,next)=>catalogUnavailable?res.sendStatus(503):next());
    app.use(`/packages/${command}`,(_req,res,next)=>unavailable?res.sendStatus(503):next());
    app.use('/packages',(req,res,next)=>express.static(current.packages,{fallthrough:false})(req,res,next));
    app.use((req,res,next)=>express.static(current.kernel)(req,res,next));
    server=app.listen(0,'127.0.0.1'); await once(server,'listening');
    const origin=`http://127.0.0.1:${server.address().port}`;
    const profile=path.join(scratch,'profile');
    browser=spawn(executable,['--headless','--disable-gpu','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
    const port=await waitFor('Chromium',async()=> (await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8').catch(()=> '')).split('\n')[0]);
    const targets=await (await fetch(`http://127.0.0.1:${port}/json/list`,{signal:AbortSignal.timeout(5000)})).json();
    socket=new WebSocket((targets.find(target=>target.url==='about:blank')??targets.find(target=>target.type==='page')).webSocketDebuggerUrl);
    await once(socket,'open');
    let id=0;
    function cdp(method,params={}) {
        const request=++id;
        return new Promise((resolve,reject)=>{
            const receive=({data})=>{const message=JSON.parse(data);if(message.id!==request)return;socket.removeEventListener('message',receive);message.error?reject(new Error(message.error.message)):resolve(message.result);};
            socket.addEventListener('message',receive);
            socket.send(JSON.stringify({id:request,method,params}));
        });
    }
    socket.addEventListener('message',({data})=>{
        const message=JSON.parse(data);
        if(message.method==='Runtime.exceptionThrown') console.error(message.params.exceptionDetails.exception?.description??message.params.exceptionDetails.text);
    });
    await cdp('Runtime.enable');
    async function evaluate(expression) {
        const result=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
        if(result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
        return result.result?.value;
    }
    async function navigate(name) {
        const url=`${origin}/?build=${name}&timestamp=${Date.now()}`;
        await cdp('Page.navigate',{url});
        try { await waitFor('test kernel',()=>evaluate(`location.href===${JSON.stringify(url)} && typeof window.seedTrustRoot === "function"`).catch(()=>false)); }
        catch(error) { console.error(await evaluate(`({url:location.href,body:document.body?.innerText,scripts:[...document.scripts].map(script=>script.src)})`).catch(()=>null)); throw error; }
    }
    await navigate('a');
    const stores=['normal','installation','migration'];
    for(const store of stores) {
        const initial=await evaluate(`seedTrustRoot(${JSON.stringify(store)})`);
        assert.equal(initial.signature,a.signature);
        assert.equal(initial.valid,true);
        assert.equal(initial.executable,true);
    }
    // The installation and migration interruptions need separate old-trust page loads.
    await evaluate('interruptTrustRoot("installation","installation"); true');
    await waitFor('durable installation interruption',async()=>{
        const error=await evaluate('window.trustInterruptionError'); if(error) throw new Error(error);
        return evaluate('window.trustInterruptionReached');
    });
    await navigate('a');
    await evaluate('interruptTrustRoot("migration","migration"); true');
    await waitFor('durable migration interruption',async()=>{
        const error=await evaluate('window.trustInterruptionError'); if(error) throw new Error(error);
        return evaluate('window.trustInterruptionReached');
    });
    current=b;
    await navigate('b');
    for(const store of stores) {
        const old=await evaluate(`inspectTrustRoot(${JSON.stringify(store)})`);
        assert.equal(old.valid,false);
        assert.equal(old.executable,false);
        assert.equal(old.signature,a.signature);
        if(store==='installation') {assert.equal(old.hadJournal,true);assert.equal(old.journal,false);}
        assert.match(old.user,/^keep /);assert.match(old.data,/^keep /);
    }
    unavailable=true;
    const failed=await evaluate('repairTrustRoot("normal")');
    assert.ok(failed.error); assert.equal(failed.valid,false);assert.equal(failed.executable,false);
    unavailable=false;
    // The old catalog cannot authorize recovery when the new root's catalog is unavailable.
    catalogUnavailable=true;
    await assert.rejects(evaluate('repairTrustRoot("migration")'), /Failed to load system package index: 503/);
    const retained=await evaluate('inspectTrustRoot("migration")');
    assert.equal(retained.signature,a.signature);
    assert.equal(retained.valid,false);
    assert.equal(retained.executable,false);
    catalogUnavailable=false;
    for(const store of stores) {
        const result=await evaluate(`repairTrustRoot(${JSON.stringify(store)})`);
        assert.equal(result.error,null);
        assert.equal(result.signature,b.signature);
        assert.equal(result.valid,true);
        assert.equal(result.executable,true);
        assert.equal(result.migrationPending,false);
        assert.equal(result.journal,false);
        assert.equal(result.user,'keep C:/User/TrustRoot/keep.txt');
        assert.equal(result.data,'keep C:/ProgramData/TrustRoot/keep.txt');
        console.log(`Trust root switch: ${store} verified, recovered and preserved user data`);
    }
    console.log('Independent trust roots rejected old receipts and WRT execution, including failed repairs and interrupted journals');
} finally {
    socket?.close();server?.close();
    if(browser?.pid&&browser.exitCode===null&&browser.signalCode===null){const exited=once(browser,'exit');browser.kill();await exited;}
    if(path.dirname(scratch)===directory) await fs.rm(scratch,{recursive:true,force:true,maxRetries:10,retryDelay:200});
}
