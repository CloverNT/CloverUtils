import type { Cleanup, CloverStyleHandle } from "clover:renderer";
import type { CloverUtilsConfig } from "../../shared";
import type { RendererFeature } from "./types";

import { dom, vue } from "clover:renderer";

const STYLE_ID = "cloverutils-update-ui-blocker-styles";

const HIDE_UPDATE_MENU_CSS = `
.q-context-menu-item:has(.setting-item-update),
.more-menu .q-context-menu-item:has(.setting-item-update) {
    display: none !important;
}
`;

interface FuncMenuItemLike {
    label?: string;
    type?: number;
}

interface MenuPopupRefLike {
    open?: (pos: { x: number; y: number }) => unknown;
}

interface FuncMenuVmLike {
    isInMacAudit?: boolean;
    isAppStore?: boolean;
    MenuType?: {
        Update?: number;
    };
    unreadCntStore?: {
        updateUnreadCnt?: number;
        setUpdateBadge?: (val: number) => void;
    };
    $refs?: {
        menu?: MenuPopupRefLike;
    };
    $forceUpdate?: () => void;
}

export class UpdateUiBlockerFeature implements RendererFeature {
    readonly id = "update-ui-blocker";

    private enabled = false;
    private hooked = false;
    private disposed = false;
    private styleHandle: CloverStyleHandle | null = null;
    private readonly cleanups: Cleanup[] = [];
    private readonly trackedMenus = new Set<FuncMenuVmLike>();

    installHooks(): void {
        if (this.hooked || this.disposed) {
            return;
        }
        this.hooked = true;

        const isActive = (): boolean => !this.disposed && this.enabled;
        const patchedMethodBags = new WeakSet<object>();

        const patchMethodsBag = (methods: Record<string, unknown>): Cleanup | null => {
            if (patchedMethodBags.has(methods)) {
                return null;
            }
            const origCond = methods.conditional;
            const origPos = methods.updatePosition;
            if (typeof origCond !== "function" || typeof origPos !== "function") {
                return null;
            }
            patchedMethodBags.add(methods);

            const wrappedCond = function (this: FuncMenuVmLike, ...args: unknown[]): unknown {
                const res = (origCond as (...a: unknown[]) => unknown).apply(this, args);
                if (!isActive() || !Array.isArray(res)) {
                    return res;
                }
                const updateType = Number(this.MenuType?.Update ?? 3);
                return (res as FuncMenuItemLike[]).filter(
                    item => item?.label !== "检查更新" && item?.type !== updateType,
                );
            };

            const wrappedPos = function (this: FuncMenuVmLike, ...args: unknown[]): unknown {
                if (!isActive() || this.isInMacAudit || this.isAppStore) {
                    return (origPos as (...a: unknown[]) => unknown).apply(this, args);
                }
                const menuRef = this.$refs?.menu;
                const origOpen = menuRef?.open;
                if (!menuRef || typeof origOpen !== "function") {
                    return (origPos as (...a: unknown[]) => unknown).apply(this, args);
                }
                menuRef.open = (pos: { x: number; y: number }): unknown =>
                    origOpen.call(menuRef, { x: pos.x, y: pos.y + 40 });
                try {
                    return (origPos as (...a: unknown[]) => unknown).apply(this, args);
                }
                finally {
                    if (menuRef.open !== origOpen) {
                        menuRef.open = origOpen;
                    }
                }
            };

            methods.conditional = wrappedCond;
            methods.updatePosition = wrappedPos;
            return () => {
                patchedMethodBags.delete(methods);
                if (methods.conditional === wrappedCond) {
                    methods.conditional = origCond;
                }
                if (methods.updatePosition === wrappedPos) {
                    methods.updatePosition = origPos;
                }
            };
        };

        this.cleanups.push(
            vue.onComponent(
                {
                    where: inst =>
                        typeof inst.proxy?.handleUpdateClick === "function"
                        && typeof inst.proxy?.conditional === "function"
                        && typeof inst.proxy?.updatePosition === "function",
                },
                {
                    beforeCreate: inst => {
                        const rawType = (inst.raw as { type?: { methods?: unknown } } | null)?.type;
                        if (rawType?.methods && typeof rawType.methods === "object") {
                            const off = patchMethodsBag(
                                rawType.methods as Record<string, unknown>,
                            );
                            if (off) {
                                this.cleanups.push(off);
                            }
                        }
                    },
                    mounted: inst => {
                        const vm = inst.proxy as FuncMenuVmLike | null;
                        if (!vm) {
                            return;
                        }
                        this.trackedMenus.add(vm);
                        if (isActive()) {
                            this.clearUpdateBadge(vm);
                        }
                        return () => {
                            this.trackedMenus.delete(vm);
                        };
                    },
                },
            ),
        );
    }

    init(config: CloverUtilsConfig): void {
        this.disposed = false;
        this.enabled = config.enhancement.disableUpdateCheck;
        this.installHooks();
        this.syncUiState();
    }

    onConfigChange(next: CloverUtilsConfig, prev: CloverUtilsConfig): void {
        const nextEnabled = next.enhancement.disableUpdateCheck;
        if (nextEnabled === prev.enhancement.disableUpdateCheck && nextEnabled === this.enabled) {
            return;
        }
        this.enabled = nextEnabled;
        this.syncUiState();
    }

    dispose(): void {
        this.disposed = true;
        this.styleHandle?.();
        this.styleHandle = null;
        for (const off of this.cleanups.splice(0).toReversed()) {
            off();
        }
        this.trackedMenus.clear();
        this.hooked = false;
    }

    private clearUpdateBadge(vm: FuncMenuVmLike): void {
        try {
            if ((vm.unreadCntStore?.updateUnreadCnt ?? 0) > 0) {
                vm.unreadCntStore?.setUpdateBadge?.(0);
            }
        }
        catch {}
    }

    private syncUiState(): void {
        if (this.enabled) {
            if (!this.styleHandle) {
                this.styleHandle = dom.injectStyle(HIDE_UPDATE_MENU_CSS, {
                    id: STYLE_ID,
                    kinds: ["main"],
                });
            }
        }
        else {
            this.styleHandle?.();
            this.styleHandle = null;
        }

        for (const vm of this.trackedMenus) {
            if (this.enabled) {
                this.clearUpdateBadge(vm);
            }
            try {
                vm.$forceUpdate?.();
            }
            catch {}
        }
    }
}
