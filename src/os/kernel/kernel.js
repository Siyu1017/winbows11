import SystemInformation from "../runtime/systemInformation.ts";
import { EventEmitter, randomID } from "../../shared/utils.ts";
import initializeSystem from "../system/system.js";
import raiseBSOD from "../errors/raiseBSOD.js";
import ModuleManager from "../moduleManager.js";
import Logger from "../runtime/logger.js";
import timer from "../runtime/timer.js";
import { winbowsIcon } from "../ui/viewport.js";
import options from "../runtime/systemOptions.ts";
import initializeWRT from "./wrt/wrt.ts";

async function main() {
    // TODO: i18n

    const logger = new Logger({
        module: 'Kernel'
    })
    timer.groupEnd('Boot');
    timer.group('Kernel');

    logger.info('Initializing kernel...');
    logger.debug(`System Information:\nBuild ID: ${SystemInformation.buildId}\nLocal Build ID: ${SystemInformation.localBuildId}\nWinbows Version: ${SystemInformation.version}\nMode: ${SystemInformation.mode}`);

    initializeWRT();
    const _WRT = ModuleManager.get('WRT');
    const tasklist = ModuleManager.get('tasklist');

    const IPCManager = new ((() => {
        const pipes = new Map();        // PipeName -> Pipe Server ( Pipe )
        const runtimeIds = new Map();   // RuntimeID -> IPC Object

        /**
         * @typedef {Object} PipeData
         * @property {string} type
         * @property {"server"|"client"|"unknown"} from
         * @property {*} data
         * @property {string|null} clientId
         */

        class PipeClient extends EventEmitter {
            constructor(server, owner) {
                super();

                if (!owner) return;

                this.server = server;
                this.clientId = randomID(12);
                this.closed = false;
                this.owner = owner;

                // Connect to server
                this.server.connect(this);
            }

            // ------------ User Methods ------------ //
            /**
             * @param {"data"|"connect"|"disconnect"|"close"|"error"} evt 
             * @param {Function} cb 
             */
            on(evt, cb) {
                if (['data', 'connect', 'disconnect', 'close', 'error'].includes(evt)) {
                    super.on(evt, cb);
                } else {
                    throw new Error(`Event name must be one of: data, connect, disconnect, close, or error. Received: ${evt}`);
                }
            }

            /**
             * @param {*} message 
             */
            send(message) {
                if (this.closed) throw new Error('Client is closed.');
                this.server._emit('data', {
                    type: 'data',
                    from: 'client',
                    data: message,
                    clientId: this.clientId,
                    owner: this.owner
                })
            }

            disconnect() {
                this.server._emit('disconnect', {
                    type: 'disconnect',
                    from: 'client',
                    data: this.clientId,
                    clientId: this.clientId,
                    owner: this.owner
                })
            }

            // ------------ Server Methods ------------ //
            close() {
                this.disconnect();
                this.closed = true;
                this.clientId = null;
                this._emit('close', {
                    type: 'close',
                    from: 'client',
                    data: this.clientId,
                    clientId: this.clientId,
                    owner: this.owner
                })
            }

            /**
             * @param {PipeData} data 
             */
            receive(data) {
                if (!{}.toString.call(data) === '[object Object]') throw new Error('Data must be an object');

                this._emit('data', {
                    type: 'data',
                    from: data.from === 'server' ? 'server' : data.from === 'client' ? 'client' : 'unknown',
                    data: data.data,
                    clientId: data.clientId ?? null,
                    owner: this.owner
                });
            }
        }

        // Pipe ( Server side )
        class Pipe extends EventEmitter {
            constructor(pipeName, owner) {
                super();

                if (!owner) return;

                if (pipes.has(pipeName)) {
                    throw new Error(`Pipe ${pipeName} already exists`);
                }

                this.pipeName = pipeName;
                this.clients = new Map();
                this.owner = owner;

                pipes.set(pipeName, this);
            }

            // ------------ Client Methods ------------ //
            /**
             * Note: Use super._emit inside the Pipe class to prevent data filtering
             * @param {string} evt 
             * @param {PipeData} dt 
             */
            _emit(evt, dt) {
                if (evt === 'data') {
                    if (!dt.clientId || !this.clients.has(dt.clientId)) throw new Error(`Client ${dt.clientId} does not exist.`);
                    super._emit(evt, {
                        type: evt,
                        from: dt.from,
                        data: dt.data,
                        clientId: dt.clientId,
                        owner: dt.owner
                    })
                } else if (evt === 'disconnect') {
                    if (!dt.clientId || !this.clients.has(dt.clientId)) throw new Error(`Client ${dt.clientId} does not exist.`);
                    this.clients.delete(dt.clientId);
                    super._emit(evt, {
                        type: evt,
                        from: dt.from,
                        data: dt.clientId,
                        clientId: dt.clientId,
                        owner: dt.owner
                    })
                } else {
                    super._emit(evt, dt);
                }
            }

            // ------------ Server Methods ------------ //
            /**
             * Send a message to the specified client. If clientId is not specified, the message is broadcast.
             * @param {*} message 
             * @param {string} [targetClientId]
             */
            send(message, targetClientId) {
                if (targetClientId) {
                    const client = this.clients.get(targetClientId);
                    if (!client) throw new Error(`Client ${targetClientId} not found`);

                    client.receive({
                        type: 'data',
                        from: 'server',
                        data: message,
                        clientId: null,
                        owner: this.owner
                    });
                } else {
                    this.broadcast(message);
                }
            }

            /**
             * Broadcast a message to all connected clients.
             * @param {*} message 
             */
            broadcast(message) {
                this.clients.values().forEach(client => {
                    client.receive({
                        type: 'data',
                        from: 'server',
                        data: message,
                        clientId: null,
                        owner: this.owner
                    });
                })
            }
            disconnect(clientId) {
                const client = this.clients.get(clientId);
                if (!client) throw new Error(`Client ${clientId} not found`);

                client.close();

                this.clients.delete(clientId);
                super._emit('disconnect', {
                    type: 'disconnect',
                    from: 'server',
                    data: clientId,
                    clientId: null,
                    owner: this.owner
                })
            }
            close() {
                this.clients.values().forEach((client) => {
                    client.close();
                });
                pipes.delete(this.pipeName);
                super._emit('close', {
                    type: 'close',
                    from: 'server',
                    data: null,
                    clientId: null,
                    owner: this.owner
                });
            }

            // ------------ IPC ------------ //
            connect(client) {
                const clientId = client.clientId;
                this.clients.set(clientId, client);

                super._emit('connect', {
                    type: 'connect',
                    from: 'server',
                    data: clientId,
                    clientId: null,
                    owner: this.owner
                })

                return client;
            }
        }

        // IPC API for WRT
        class IPC {
            constructor(runtimeId) {
                if (runtimeIds.has(runtimeId)) {
                    const err = new Error(`Runtime ${runtimeId} already exists`);
                    logger.error(err);
                    return raiseBSOD(err);
                }

                this.runtimeId = runtimeId;
                this.servers = [];
                this.clients = [];
                runtimeIds.set(runtimeId, this);
            }

            // Server side
            listen(pipeName) {
                const pipe = new Pipe(pipeName, this.runtimeId);

                this.servers.push(pipe);
                pipe.on('close', () => {
                    this.servers = this.servers.filter(p => p !== pipe);
                })

                return pipe;
            }

            // Client side
            connect(pipeName) {
                const server = pipes.get(pipeName);
                if (!server) throw new Error(`Pipe ${pipeName} not found`);

                const client = new PipeClient(server, this.runtimeId);
                this.clients.push(client);
                client.on('close', () => {
                    this.clients = this.clients.filter(c => c !== client);
                })

                return {
                    on: client.on.bind(client),
                    off: client.off.bind(client),
                    send: client.send.bind(client),
                    disconnect: client.disconnect.bind(client)
                }
            }

            close() {
                this.clients.forEach((client) => {
                    client.close();
                });
                this.servers.forEach((server) => {
                    server.close();
                });
                runtimeIds.delete(this.runtimeId);
            }
        }

        // IPC Manager
        return class extends EventEmitter {
            constructor() {
                super();
            }

            request(runtimeId) {
                return new IPC(runtimeId)
            }

            pipes() {
                return pipes.keys();
            }

            pipe(pipeName) {
                return pipes.get(pipeName);
            }

            close(runtimeId) {
                runtimeIds.get(runtimeId)?.close();
            }
        }
    })());
    logger.info("IPC Manager loaded");
    timer.mark('IPC Manager');

    ModuleManager.update('WRT', class extends _WRT {
        constructor(options) {
            super(options);

            this.mountAPI({
                name: 'IPC',
                api: IPCManager.request(this.runtimeId)
            });
            /*
            this.mountAPI({
                name: 'WRT',
                api: _WRT
            });*/

            this.process.on('exit', () => {
                IPCManager.close(this.runtimeId);
            })
        }
    }, 'kernel');

    const WRT = ModuleManager.get('WRT');
    const pseudoProcess = new WRT({
        __filename: "C:/Winbows/System/kernel/kernel.js",
        code: `//! Kernel pseudo-process
`,
        options: {
            keepAlive: true
        },
        icon: winbowsIcon
    });
    pseudoProcess.process.title = 'Winbows NT Kernel';
    pseudoProcess.process.on('exit', (code) => {
        raiseBSOD(new Error(`Kernel process exited with code ${code}`));
    })
    pseudoProcess.main();

    logger.debug("WRT context", pseudoProcess);
    logger.info("Kernel pseudo-process created");
    logger.info("Kernel initialized");
    timer.mark('Kernel process');

    await initializeSystem();
}

export default main;
