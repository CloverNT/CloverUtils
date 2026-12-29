import type { Cleanup, CloverStyleHandle, JsHookTargetQuery } from "clover:renderer";
import type { CloverUtilsConfig } from "../../shared";
import type { RendererFeature } from "./types";

import { dom, vue } from "clover:renderer";
import { installJsHook } from "../js-hook-helper";

const FUNC_MENU_ITEMS_QUERY: JsHookTargetQuery = {
    label: "updateUi.funcMenu.menuItem",
    arity: 0,
    hasStrings: ["聊天记录管理", "检查更新", "退出账号"],
    callsMethods: ["conditional"],
    policy: "all",
};

const FUNC_MENU_UPDATE_POSITION_QUERY: JsHookTargetQuery = {
    label: "updateUi.funcMenu.updatePosition",
    arity: 0,
    readsProps: [
        "$refs",
        "menu",
        "isInMacAudit",
        "isAppStore",
        "isNarrow",
    ],
    callsMethods: ["getIconItemElement", "getBoundingClientRect", "open"],
    hasNumbers: [80, 40],
    policy: "all",
};

const FUNC_MENU_HANDLE_UPDATE_CLICK_QUERY: JsHookTargetQuery = {
    label: "updateUi.handleUpdateClick",
    arity: 0,
    isAsync: true,
    hasStrings: ["judgeClickNeedUpdate res is:", "当前已是最新的版本"],
    callsMethods: ["removeRedDot", "judgeClickNeedUpdate"],
    policy: "all",
};

const STYLE_ID = "cloverutils-update-ui-blocker-styles";

const HIDE_UPDATE_MENU_CSS = `
.q-context-menu-item:has(.setting-item-update) {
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

        this.cleanups.push(
            installJsHook<FuncMenuVmLike, [], unknown>(
                FUNC_MENU_ITEMS_QUERY,
                function (orig) {
                    const res = orig.call(this);
                    if (!isActive() || !Array.isArray(res)) {
                        return res;
                    }
                    const updateType = Number(this.MenuType?.Update ?? 3);
                    return (res as FuncMenuItemLike[]).filter(
                        item => item?.label !== "检查更新" && item?.type !== updateType,
                    );
                },
            ),
            installJsHook<FuncMenuVmLike, [], unknown>(
                FUNC_MENU_UPDATE_POSITION_QUERY,
                function (orig) {
                    if (!isActive() || this.isInMacAudit || this.isAppStore) {
                        return orig.call(this);
                    }
                    const menuRef = this.$refs?.menu;
                    const origOpen = menuRef?.open;
                    if (!menuRef || typeof origOpen !== "function") {
                        return orig.call(this);
                    }
                    menuRef.open = (pos: { x: number; y: number }): unknown =>
                        origOpen.call(menuRef, { x: pos.x, y: pos.y + 40 });
                    try {
                        return orig.call(this);
                    }
                    finally {
                        if (menuRef.open !== origOpen) {
                            menuRef.open = origOpen;
                        }
                    }
                },
            ),
            installJsHook<FuncMenuVmLike, [], Promise<unknown>>(
                FUNC_MENU_HANDLE_UPDATE_CLICK_QUERY,
                async function (orig) {
                    if (isActive()) {
                        return undefined;
                    }
                    return orig.call(this);
                },
            ),
            vue.onComponent(
                {
                    where: inst =>
                        typeof inst.proxy?.handleUpdateClick === "function"
                        && typeof inst.proxy?.conditional === "function"
                        && typeof inst.proxy?.updatePosition === "function",
                },
                {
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

    onConfigChange(next: CloverUtilsConfig): void {
        const nextEnabled = next.enhancement.disableUpdateCheck;
        if (nextEnabled === this.enabled) {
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
