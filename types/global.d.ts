interface HMGRMessage<T = unknown> {
    type: string;
    value?: T;
}

interface HMGRHardwarePayload {
    hardware: string;
    enabled: boolean;
}

interface HMGRRequestEvent {
    method: string;
    statusCode: number;
}

interface HardwareState {
    NIC: boolean;
}

interface NICRequestDetails {
    id: string;
    url: string;
    method: string;
    destination: RequestDestination;
    headers: [string, string][];
    clientId: string;
    body: ArrayBuffer;
}

interface NICRequestSent extends NICRequestDetails {}

interface NICRequestReceived extends NICRequestDetails {
    statusCode: number;
    statusText: string;
    ok: boolean;
    responseHeaders: [string, string][];
    response: ArrayBuffer | null;
}

interface NICStateChanged {
    enabled: boolean;
}

interface HMGREvents {
    'NIC:REQUEST:SENT': NICRequestSent;
    'NIC:REQUEST:RECEIVED': NICRequestReceived;
    'HMGR:STATE': HardwareState;
    'NIC:STATE:CHANGED': NICStateChanged;
}

interface HMGR {
    readonly state: HardwareState;

    on<K extends keyof HMGREvents>(eventName: K, callback: (value: HMGREvents[K]) => void): () => void;
    off<K extends keyof HMGREvents>(eventName: K, callback: (value: HMGREvents[K]) => void): void;
    emit<K extends keyof HMGREvents>(eventName: K, value: HMGREvents[K]): void;
    setHardware(name: string, enabled: boolean): Promise<boolean>;
    enable(name: string): Promise<boolean>;
    disable(name: string): Promise<boolean>;
    getState(): Promise<boolean>;
}

interface Window {
    HMGR: HMGR;
}
