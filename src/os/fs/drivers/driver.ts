export type RawData = Uint8Array;
export type StorageTransactionMode = 'readonly' | 'readwrite';

export type TransactionTimings = {
    firstResponseMs: number | null;
    commitWaitMs: number | null;
    requests: Record<'read' | 'exists' | 'write' | 'delete', { count: number; waitMs: number }>;
};

/** All requests on this view belong to the same storage transaction. */
export interface StorageTransaction {
    read(key: string): Promise<RawData | null>;
    write(key: string, data: RawData): Promise<void>;
    delete(key: string): Promise<void>;
    exists(key: string): Promise<boolean>;
    isEmpty(): Promise<boolean>;
    clear(): Promise<void>;
}
export type DriverOptions = {
    id: string;
    /** IndexedDB object store used by this volume. */
    storeName?: string;
}
export const DriverState = {
    Uninitialized: 0,
    Initializing: 1,
    Operational: 2,
    Error: 3,
    Closed: 4
} as const;
export type DriverState = typeof DriverState[keyof typeof DriverState];
export interface DriverCapabilities {
    readonly writable: boolean;
    readonly deletable: boolean;
    readonly persistent: boolean;
}
export interface VolumeDescriptor {
    readonly id: string;            // same as driver.id
    readonly label?: string;
    readonly persistent: boolean;   // same as driver.capabilities.persistent
    readonly capacity?: {
        total?: number;
        used?: number;
    };
}
export interface VolumeOverrides {
    readonly label: string;
    readonly capacity: {
        total?: number;
        used?: number;
    };
}

export abstract class Driver {
    readonly id!: string;

    protected constructor(opts: DriverOptions) {
        this.id = opts.id;
    }

    abstract readonly capabilities: DriverCapabilities;
    abstract readonly state: DriverState;
    abstract readonly volume: Partial<VolumeOverrides>;

    abstract init(): Promise<void>;
    abstract dispose(): Promise<void>;

    abstract read(key: string): Promise<RawData | null>;
    abstract write(key: string, data: RawData): Promise<void>;
    abstract delete(key: string): Promise<void>;
    abstract exists(key: string): Promise<boolean>;
    abstract clear(): Promise<void>;

    /** Resolve only after commit. The callback must await only transaction requests. */
    abstract transact<T>(mode: StorageTransactionMode, operation: (storage: StorageTransaction) => Promise<T>,
        timings?: TransactionTimings): Promise<T>;

    getCapacity?(): Promise<{ used: number; total?: number }>;
    healthCheck?(): Promise<"ok" | "error">;

    public get volumeDescriptor(): VolumeDescriptor {
        return {
            id: this.id,
            persistent: this.capabilities.persistent,
            label: this.volume.label,
            capacity: this.volume.capacity
        }
    }
}
