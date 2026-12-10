import type { CloverContext } from "@clovernt/sdk";

import type { CloverUtilsConfig, DeepPartial } from "../shared";
import {
    BRIDGE_RPC,
    BRIDGE_STREAM,
    DEFAULT_CONFIG,
    normalizeConfig,
} from "../shared";

export type ConfigChangeListener = (
    next: CloverUtilsConfig,
    prev: CloverUtilsConfig,
) => void;

export class ConfigStore {
    private readonly rawCfg: ReturnType<CloverContext["config"]>;
    private current: CloverUtilsConfig;
    private readonly listeners = new Set<ConfigChangeListener>();
    private readonly ctx: CloverContext;

    constructor(ctx: CloverContext) {
        this.ctx = ctx;
        this.rawCfg = ctx.config(
            DEFAULT_CONFIG as unknown as Record<string, unknown>,
        );
        this.current = normalizeConfig(this.rawCfg.all());
        this.rawCfg.patch(this.current as unknown as Record<string, unknown>);
        this.rawCfg.save();

        this.setupBridge();
    }

    private setupBridge(): void {
        this.ctx.bridge.createStream(BRIDGE_STREAM.CONFIG_CHANGED, {
            exposure: "renderer",
            capacity: 32,
            maxBatchSize: 8,
            overflow: "coalesceLatest",
        });

        this.ctx.bridge.handle(
            BRIDGE_RPC.GET_CONFIG,
            (): CloverUtilsConfig => this.get(),
            { exposure: "renderer" },
        );

        this.ctx.bridge.handle(
            BRIDGE_RPC.PATCH_CONFIG,
            (partial: DeepPartial<CloverUtilsConfig>): CloverUtilsConfig =>
                this.patch(partial),
            { exposure: "renderer" },
        );

        this.ctx.bridge.handle(
            BRIDGE_RPC.RESET_CONFIG,
            (): CloverUtilsConfig => this.reset(),
            { exposure: "renderer" },
        );
    }

    get(): CloverUtilsConfig {
        return structuredClone(this.current);
    }

    patch(partial: DeepPartial<CloverUtilsConfig>): CloverUtilsConfig {
        const prev = this.current;
        const next = normalizeConfig(partial, prev);
        this.current = next;
        this.rawCfg.patch(next as unknown as Record<string, unknown>);
        this.rawCfg.save();
        this.notify(next, prev);
        return this.get();
    }

    reset(): CloverUtilsConfig {
        const prev = this.current;
        const next = structuredClone(DEFAULT_CONFIG);
        this.current = next;
        this.rawCfg.patch(next as unknown as Record<string, unknown>);
        this.rawCfg.save();
        this.notify(next, prev);
        return this.get();
    }

    onChange(listener: ConfigChangeListener): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private notify(next: CloverUtilsConfig, prev: CloverUtilsConfig): void {
        try {
            this.ctx.bridge.pushStream(
                BRIDGE_STREAM.CONFIG_CHANGED,
                structuredClone(next),
            );
        }
        catch (err) {
            this.ctx.logger.warn(
                `Failed to push config-changed stream: ${String(err)}`,
            );
        }

        for (const listener of this.listeners) {
            try {
                listener(structuredClone(next), structuredClone(prev));
            }
            catch (err) {
                this.ctx.logger.error(`Config change listener error: ${String(err)}`);
            }
        }
    }
}
