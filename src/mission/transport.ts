import { redactUrlsInText } from '../provider/configValidation';

export type TransportKind = 'http';

export interface TransportTarget {
    kind: TransportKind;
    /** Explicitly configured HTTP(S) base URL, empty when invalid. */
    baseUrl: string;
}

export interface TransportProbeOptions {
    probeTimeoutMs?: number;
}

export type TransportLogger = (message: string) => void;

/** Parse an explicit HTTP(S) URL without inferring or substituting a host. */
export function parseServerUrl(rawUrl: string): TransportTarget {
    const value = rawUrl.trim();
    try {
        const parsed = new URL(value);
        if (
            (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
            parsed.hostname &&
            !parsed.username &&
            !parsed.password
        ) {
            const baseUrl = value.replace(/\/+$/, '');
        return { kind: 'http', baseUrl: baseUrl.replace(/\/(?:openai\/)?v1$/i, '') };
        }
    } catch { /* config validation reports empty or malformed values */ }
    return { kind: 'http', baseUrl: '' };
}

/** A single configured endpoint; never builds alternate targets. */
export function buildTransportChain(serverUrl: string): TransportTarget[] {
    return [parseServerUrl(serverUrl)];
}

/** Probe the configured target only. */
export async function probeTransport(
    target: TransportTarget,
    log?: TransportLogger,
    options?: TransportProbeOptions
): Promise<boolean> {
    const logger = log ?? (() => undefined);
    if (!target.baseUrl) { return false; }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options?.probeTimeoutMs ?? 1500);
    try {
        const response = await fetch(`${target.baseUrl}/v1/models`, {
            method: 'GET',
            redirect: 'manual',
            signal: controller.signal,
        });
        logger(`Configured server ${redactUrlsInText(target.baseUrl)} responded with HTTP ${response.status}`);
        return true;
    } catch (error) {
        logger(`Configured server ${redactUrlsInText(target.baseUrl)} is not reachable (${redactUrlsInText(error instanceof Error ? error.message : String(error))})`);
        return false;
    } finally {
        clearTimeout(timer);
    }
}

/** Preserve the configured endpoint even when its reachability probe fails. */
export async function resolveActiveTransport(
    serverUrl: string,
    log?: TransportLogger,
    options?: TransportProbeOptions
): Promise<TransportTarget> {
    const target = parseServerUrl(serverUrl);
    if (target.baseUrl) { await probeTransport(target, log, options); }
    return target;
}
