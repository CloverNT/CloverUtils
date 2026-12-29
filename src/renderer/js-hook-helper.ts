import type {
    Cleanup,
    JsHookBatchInlineSpec,
    JsHookHandle,
    JsHookOptions,
    JsHookTargetQuery,
} from "clover:renderer";

import { hasJsHook, jsHook } from "clover:renderer";
import { rendererLog } from "./bridge-client";

export type InlineHookDetour<
    TThis = unknown,
    TArgs extends unknown[] = unknown[],
    TRet = unknown,
> = (
    this: TThis,
    orig: (this: TThis, ...args: TArgs) => TRet,
    ...args: TArgs
) => TRet;

interface QueuedHook {
    query: JsHookTargetQuery;
    detour: JsHookBatchInlineSpec["detour"];
    options: JsHookOptions;
    handle: JsHookHandle | null;
    disposed: boolean;
}

let loggedEngineState = false;
let activeBatch: QueuedHook[] | null = null;

function logEngineOnce(): void {
    if (loggedEngineState) {
        return;
    }
    loggedEngineState = true;
    try {
        const st = jsHook.status();
        rendererLog.info(
            `[JsHook] Active (compilerHooked=${st.compilerHooked}, trackedScripts=${st.trackedScripts})`,
        );
    }
    catch {}
}

function installSingleQueued(entry: QueuedHook): void {
    if (entry.disposed) {
        return;
    }
    const label = entry.query.label ?? "anonymous";
    try {
        const handle = jsHook.inline(entry.query, entry.detour, entry.options);
        if (entry.disposed) {
            try {
                handle.remove();
            }
            catch {}
            return;
        }
        entry.handle = handle;
    }
    catch (err) {
        rendererLog.warn(`[JsHook] Failed to install "${label}": ${String(err)}`);
    }
}

export function withJsHookBatch(fn: () => void): void {
    if (activeBatch !== null) {
        fn();
        return;
    }
    const queue: QueuedHook[] = [];
    activeBatch = queue;
    try {
        fn();
    }
    finally {
        activeBatch = null;
    }

    const pending = queue.filter(e => !e.disposed);
    if (pending.length === 0) {
        return;
    }
    if (!hasJsHook()) {
        if (!loggedEngineState) {
            loggedEngineState = true;
            rendererLog.warn("[JsHook] Native jsHook engine unavailable; skipping hooks");
        }
        return;
    }
    logEngineOnce();

    if (pending.length > 1) {
        try {
            const handles = jsHook.inlineBatch(
                pending.map(e => ({
                    target: e.query,
                    detour: e.detour,
                    options: e.options,
                })),
            );
            for (let i = 0; i < pending.length && i < handles.length; ++i) {
                const entry = pending[i];
                const handle = handles[i];
                if (!entry || !handle) {
                    continue;
                }
                if (entry.disposed) {
                    try {
                        handle.remove();
                    }
                    catch {}
                }
                else {
                    entry.handle = handle;
                }
            }
            return;
        }
        catch (err) {
            rendererLog.warn(`[JsHook] Batch install failed (${String(err)}); retrying individually`);
        }
    }

    for (const entry of pending) {
        installSingleQueued(entry);
    }
}

export function installJsHook<
    TThis = unknown,
    TArgs extends unknown[] = unknown[],
    TRet = unknown,
>(
    query: JsHookTargetQuery,
    detour: InlineHookDetour<TThis, TArgs, TRet>,
    options?: JsHookOptions,
): Cleanup {
    const mergedOptions: JsHookOptions = {
        watchFutureScripts: true,
        ...options,
    };

    if (activeBatch !== null) {
        const entry: QueuedHook = {
            query,
            detour: detour as QueuedHook["detour"],
            options: mergedOptions,
            handle: null,
            disposed: false,
        };
        activeBatch.push(entry);
        return () => {
            entry.disposed = true;
            const handle = entry.handle;
            entry.handle = null;
            if (handle) {
                try {
                    handle.remove();
                }
                catch {}
            }
        };
    }

    const label = query.label ?? "anonymous";
    if (!hasJsHook()) {
        if (!loggedEngineState) {
            loggedEngineState = true;
            rendererLog.warn("[JsHook] Native jsHook engine unavailable; skipping hooks");
        }
        return () => {};
    }

    logEngineOnce();

    try {
        const handle = jsHook.inline<(this: TThis, ...args: TArgs) => TRet>(
            query,
            detour,
            mergedOptions,
        );
        return () => {
            try {
                handle.remove();
            }
            catch {}
        };
    }
    catch (err) {
        rendererLog.warn(`[JsHook] Failed to install "${label}": ${String(err)}`);
        return () => {};
    }
}
