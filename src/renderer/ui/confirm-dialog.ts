import type { CloverStyleHandle } from "clover:renderer";
import { dom } from "clover:renderer";

const DIALOG_STYLE_ID = "cloverutils-confirm-dialog-styles";

const DIALOG_CSS = `
.cu-confirm-backdrop {
    position: fixed;
    inset: 0;
    z-index: 99999;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.42);
    animation: cu-confirm-fade-in 0.12s ease-out;
    user-select: none;
}

.cu-confirm-card {
    width: min(360px, calc(100vw - 32px));
    padding: 18px 20px 16px;
    border-radius: 12px;
    background: var(--bg_top_light, #ffffff);
    color: var(--text_primary, #1f2329);
    border: 1px solid rgba(128, 128, 128, 0.16);
    box-shadow: 0 14px 38px rgba(0, 0, 0, 0.22);
    animation: cu-confirm-pop-in 0.14s cubic-bezier(0.2, 0.85, 0.32, 1);
    box-sizing: border-box;
}

body[q-theme="dark"] .cu-confirm-card {
    background: var(--bg_top_light, #26282e);
    color: var(--text_primary, #f0f2f5);
    border-color: rgba(255, 255, 255, 0.11);
    box-shadow: 0 16px 42px rgba(0, 0, 0, 0.48);
}

.cu-confirm-title {
    margin: 0 0 8px;
    font-size: 15px;
    font-weight: 600;
    line-height: 1.4;
}

.cu-confirm-message {
    margin: 0;
    font-size: 13.5px;
    line-height: 1.56;
    color: var(--text_secondary, #57606a);
    word-break: break-word;
}

body[q-theme="dark"] .cu-confirm-message {
    color: var(--text_secondary, rgba(255, 255, 255, 0.72));
}

.cu-confirm-preview {
    margin-top: 10px;
    padding: 6px 10px;
    border-radius: 6px;
    font-size: 12px;
    line-height: 1.45;
    background: rgba(127, 132, 142, 0.11);
    border-left: 2.5px solid var(--brand_standard, #0099ff);
    color: var(--text_secondary, #57606a);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.cu-confirm-preview.is-danger {
    border-left-color: #e54d42;
}

body[q-theme="dark"] .cu-confirm-preview {
    background: rgba(255, 255, 255, 0.06);
    color: rgba(255, 255, 255, 0.72);
}

.cu-confirm-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 18px;
}

.cu-confirm-btn {
    min-width: 72px;
    height: 30px;
    padding: 0 14px;
    border-radius: 6px;
    font-family: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
    box-sizing: border-box;
}

.cu-confirm-btn:focus-visible {
    outline: 2px solid var(--brand_standard, #0099ff);
    outline-offset: 1px;
}

.cu-confirm-btn--cancel {
    border: 1px solid rgba(127, 132, 142, 0.28);
    background: transparent;
    color: inherit;
}

.cu-confirm-btn--cancel:hover {
    background: rgba(127, 132, 142, 0.12);
}

.cu-confirm-btn--primary {
    border: 1px solid transparent;
    background: var(--brand_standard, #0099ff);
    color: #ffffff;
}

.cu-confirm-btn--primary:hover {
    opacity: 0.9;
}

.cu-confirm-btn--danger {
    border: 1px solid transparent;
    background: #e54d42;
    color: #ffffff;
}

.cu-confirm-btn--danger:hover {
    background: #d63f35;
}

@keyframes cu-confirm-fade-in {
    from { opacity: 0; }
    to { opacity: 1; }
}

@keyframes cu-confirm-pop-in {
    from {
        opacity: 0;
        transform: scale(0.95);
    }
    to {
        opacity: 1;
        transform: scale(1);
    }
}
`;

export interface ConfirmDialogOptions {
    title: string;
    message: string;
    preview?: string;
    confirmText?: string;
    cancelText?: string;
    danger?: boolean;
}

let styleHandle: CloverStyleHandle | null = null;
let dismissCurrent: (() => void) | null = null;

function ensureDialogStyle(): void {
    if (styleHandle)
        return;
    styleHandle = dom.injectStyle(DIALOG_CSS, {
        id: DIALOG_STYLE_ID,
    });
}

export function disposeConfirmDialogHost(): void {
    dismissCurrent?.();
    dismissCurrent = null;
    styleHandle?.();
    styleHandle = null;
}

export function showConfirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
    ensureDialogStyle();
    dismissCurrent?.();

    return new Promise<boolean>(resolve => {
        let settled = false;

        const backdrop = document.createElement("div");
        backdrop.className = "cu-confirm-backdrop cu-cjk-skip";
        backdrop.setAttribute("role", "dialog");
        backdrop.setAttribute("aria-modal", "true");

        const card = document.createElement("div");
        card.className = "cu-confirm-card";

        const titleEl = document.createElement("h3");
        titleEl.className = "cu-confirm-title";
        titleEl.textContent = options.title;

        const msgEl = document.createElement("p");
        msgEl.className = "cu-confirm-message";
        msgEl.textContent = options.message;

        card.append(titleEl, msgEl);

        if (options.preview) {
            const previewEl = document.createElement("div");
            previewEl.className = options.danger
                ? "cu-confirm-preview is-danger"
                : "cu-confirm-preview";
            previewEl.textContent = options.preview;
            previewEl.title = options.preview;
            card.append(previewEl);
        }

        const actions = document.createElement("div");
        actions.className = "cu-confirm-actions";

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "cu-confirm-btn cu-confirm-btn--cancel";
        cancelBtn.textContent = options.cancelText || "取消";

        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = options.danger
            ? "cu-confirm-btn cu-confirm-btn--danger"
            : "cu-confirm-btn cu-confirm-btn--primary";
        confirmBtn.textContent = options.confirmText || "确定";

        actions.append(cancelBtn, confirmBtn);
        card.append(actions);
        backdrop.append(card);

        const finish = (result: boolean): void => {
            if (settled)
                return;
            settled = true;
            window.removeEventListener("keydown", onKeyDown, true);
            backdrop.remove();
            if (dismissCurrent === cancelCurrent) {
                dismissCurrent = null;
            }
            resolve(result);
        };

        function cancelCurrent(): void {
            finish(false);
        }

        function onKeyDown(ev: KeyboardEvent): void {
            if (ev.key === "Escape") {
                ev.preventDefault();
                ev.stopPropagation();
                finish(false);
            }
        }

        dismissCurrent = cancelCurrent;

        cancelBtn.addEventListener("click", ev => {
            ev.stopPropagation();
            finish(false);
        });
        confirmBtn.addEventListener("click", ev => {
            ev.stopPropagation();
            finish(true);
        });
        backdrop.addEventListener("mousedown", ev => {
            if (ev.target === backdrop) {
                finish(false);
            }
        });

        window.addEventListener("keydown", onKeyDown, true);
        document.body.append(backdrop);

        window.requestAnimationFrame(() => {
            if (settled)
                return;
            if (options.danger) {
                cancelBtn.focus();
            }
            else {
                confirmBtn.focus();
            }
        });
    });
}
