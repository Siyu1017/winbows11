import { associateDiagnosticFailure, WinbowsDebugLog } from "../runtime/debugLog.js";
import { PACKAGE_NAME_RE, VERSION_RE } from "../../shared/packages/constants";
import type { PackageSignatureResult } from "./types";

let nextId = 0;

/** One instance per operation, including overlapping operations for the same package. */
export class PackageOperation {
    readonly id = `pkg-${++nextId}`;
    private packageName: string | null = null;
    private version: string | null = null;
    private stage = "start";
    private started = performance.now();

    constructor(
        private readonly operation: string,
        private readonly packageSource: "network" | "installed",
        name?: string,
        version?: string,
        private readonly parentOperationId?: string,
        private readonly onStep?: (stage: string) => void
    ) {
        this.identify(name, version);
    }

    identify(name?: string, version?: string): void {
        if (name && name.length <= 160 && PACKAGE_NAME_RE.test(name)) this.packageName = name;
        if (version && version.length <= 80 && VERSION_RE.test(version)) this.version = version;
    }

    private context() {
        return {
            operation: this.operation,
            operationId: this.id,
            parentOperationId: this.parentOperationId ?? null,
            packageName: this.packageName,
            version: this.version,
            packageSource: this.packageSource,
            stage: this.stage
        };
    }

    step(stage: string, details?: Record<string, unknown>): void {
        this.stage = stage;
        this.record("stage", details);
        this.onStep?.(stage);
    }

    record(event: string, details?: Record<string, unknown>): void {
        WinbowsDebugLog.append({ module: "PackageManager", level: "debug", args: [
            { event: "package-operation", ...this.context(), status: event, ...details }
        ] });
    }

    signatureResult(signature: PackageSignatureResult): void {
        this.record("signature-result", {
            signatureStatus: signature.status, valid: signature.valid, trusted: signature.trusted,
            keyId: signature.status === "unknown-key" || signature.status === "unsupported-algorithm" ? null : signature.keyId,
            ...signature.diagnostics
        });
    }

    async run<T>(work: () => Promise<T>): Promise<T> {
        this.record("started");
        try {
            const result = await work();
            this.record("completed", { durationMs: Math.round(performance.now() - this.started) });
            return result;
        } catch (error) {
            const context = this.context();
            associateDiagnosticFailure(error, context);
            WinbowsDebugLog.append({ module: "PackageManager", level: "error", args: [
                { event: "package-operation", ...context, status: "failed", durationMs: Math.round(performance.now() - this.started) },
                error
            ] });
            throw error;
        }
    }
}
