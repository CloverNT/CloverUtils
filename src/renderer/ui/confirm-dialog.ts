import type { CloverStyleHandle } from "clover:renderer";
import { dom } from "clover:renderer";

const DIALOG_STYLE_ID = "cloverutils-confirm-dialog-styles";
const MIN_CONFIRM_ARM_MS = 80;

const CLOSE_ICON_SVG = "<svg viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M4.2 4.2L11.8 11.8M11.8 4.2L4.2 11.8\" stroke=\"currentColor\" stroke-width=\"1.2\" stroke-linecap=\"round\"/></svg>";

const DANGER_ICON_SVG = "<svg viewBox=\"0 0 20 20\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><circle cx=\"10\" cy=\"10\" r=\"8\" fill=\"currentColor\" fill-opacity=\"0.12\"/><circle cx=\"10\" cy=\"10\" r=\"7.4\" stroke=\"currentColor\" stroke-width=\"1.2\"/><path d=\"M10 6.2V10.6\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"round\"/><circle cx=\"10\" cy=\"13.5\" r=\"0.9\" fill=\"currentColor\"/></svg>";

const INFO_ICON_SVG = "<svg viewBox=\"0 0 20 20\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><circle cx=\"10\" cy=\"10\" r=\"8\" fill=\"currentColor\" fill-opacity=\"0.12\"/><circle cx=\"10\" cy=\"10\" r=\"7.4\" stroke=\"currentColor\" stroke-width=\"1.2\"/><path d=\"M10 9.1V13.6\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"round\"/><circle cx=\"10\" cy=\"6.5\" r=\"0.9\" fill=\"currentColor\"/></svg>";

const PLAY_ICON_SVG = "<svg viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M5.6 3.9C5.6 3.45 6.08 3.17 6.47 3.4L12.15 6.8C12.53 7.03 12.53 7.57 12.15 7.8L6.47 11.2C6.08 11.43 5.6 11.15 5.6 10.7V3.9Z\" fill=\"currentColor\"/></svg>";

const DIALOG_CSS = `
.cu-confirm-backdrop {
    position: fixed;
    inset: 0;
    z-index: 999999;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: var(--overlay_mask_standard, rgba(0, 0, 0, 0.5));
    animation: cu-confirm-fade-in 0.14s ease-out;
    user-select: none;
    box-sizing: border-box;
}

.cu-confirm-card {
    position: relative;
    width: min(368px, calc(100vw - 32px));
    padding: 20px 22px 18px;
    border-radius: 10px;
    background: var(--bg_top_light, #ffffff);
    color: var(--text_primary, #000000);
    border: 1px solid var(--border_primary, rgba(0, 0, 0, 0.08));
    box-shadow: var(
        --shadow_bg_middle_primary,
        0 20px 48px rgba(0, 0, 0, 0.18),
        0 2px 14px rgba(0, 0, 0, 0.1)
    );
    animation: cu-confirm-pop-in 0.16s cubic-bezier(0.2, 0.85, 0.32, 1);
    box-sizing: border-box;
}

body[q-theme="dark"] .cu-confirm-card {
    background: var(--bg_top_light, #303030);
    color: var(--text_primary, rgba(255, 255, 255, 0.9));
    border-color: var(--border_primary, rgba(255, 255, 255, 0.14));
    box-shadow: 0 22px 54px rgba(0, 0, 0, 0.52), 0 2px 16px rgba(0, 0, 0, 0.32);
}

.cu-confirm-header {
    display: flex;
    align-items: center;
    gap: 9px;
    padding-right: 26px;
}

.cu-confirm-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    flex-shrink: 0;
    color: var(--brand_standard, #0099ff);
}

.cu-confirm-badge.is-danger {
    color: var(--feedback_error, #f74c30);
}

.cu-confirm-badge svg {
    width: 20px;
    height: 20px;
    display: block;
}

.cu-confirm-title {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    line-height: 22px;
    letter-spacing: 0.01em;
}

.cu-confirm-close {
    position: absolute;
    top: 14px;
    right: 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--icon_secondary, rgba(0, 0, 0, 0.45));
    cursor: pointer;
    transition: background-color 0.14s ease, color 0.14s ease;
}

.cu-confirm-close:hover {
    background: var(--overlay_hover, rgba(0, 0, 0, 0.05));
    color: var(--icon_primary, rgba(0, 0, 0, 0.85));
}

body[q-theme="dark"] .cu-confirm-close {
    color: var(--icon_secondary, rgba(255, 255, 255, 0.5));
}

body[q-theme="dark"] .cu-confirm-close:hover {
    background: var(--overlay_hover, rgba(255, 255, 255, 0.08));
    color: var(--icon_primary, rgba(255, 255, 255, 0.88));
}

.cu-confirm-close svg {
    width: 15px;
    height: 15px;
    display: block;
}

.cu-confirm-body {
    margin-top: 10px;
}

.cu-confirm-message {
    margin: 0;
    font-size: 13px;
    line-height: 1.58;
    color: var(--text_primary_light, rgba(0, 0, 0, 0.62));
    word-break: break-word;
}

body[q-theme="dark"] .cu-confirm-message {
    color: var(--text_primary_light, rgba(255, 255, 255, 0.68));
}

.cu-confirm-preview {
    margin-top: 12px;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--fill_standard_secondary, rgba(0, 0, 0, 0.04));
    border: 1px solid var(--border_dark, rgba(0, 0, 0, 0.07));
    display: flex;
    flex-direction: column;
    gap: 8px;
    box-sizing: border-box;
}

body[q-theme="dark"] .cu-confirm-preview {
    background: var(--fill_standard_secondary, rgba(255, 255, 255, 0.06));
    border-color: var(--border_dark, rgba(255, 255, 255, 0.09));
}

.cu-confirm-media-single {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    max-height: 164px;
    border-radius: 6px;
    overflow: hidden;
    background: rgba(0, 0, 0, 0.03);
}

body[q-theme="dark"] .cu-confirm-media-single {
    background: rgba(255, 255, 255, 0.04);
}

.cu-confirm-media-single img {
    display: block;
    max-width: 100%;
    max-height: 164px;
    width: auto;
    height: auto;
    object-fit: contain;
    border-radius: 6px;
}

.cu-confirm-media-sticker {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: flex-start;
}

.cu-confirm-media-sticker img {
    display: block;
    max-width: 88px;
    max-height: 88px;
    width: auto;
    height: auto;
    object-fit: contain;
    border-radius: 4px;
}

.cu-confirm-media-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.cu-confirm-media-cell {
    position: relative;
    width: 68px;
    height: 68px;
    border-radius: 6px;
    overflow: hidden;
    background: rgba(0, 0, 0, 0.04);
    flex-shrink: 0;
}

body[q-theme="dark"] .cu-confirm-media-cell {
    background: rgba(255, 255, 255, 0.06);
}

.cu-confirm-media-cell img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
}

.cu-confirm-media-more {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.48);
    color: #ffffff;
    font-size: 13px;
    font-weight: 600;
    pointer-events: none;
}

.cu-confirm-video-play {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    width: 30px;
    height: 30px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.56);
    color: #ffffff;
    pointer-events: none;
}

.cu-confirm-media-cell .cu-confirm-video-play {
    width: 24px;
    height: 24px;
}

.cu-confirm-video-play svg {
    width: 16px;
    height: 16px;
    display: block;
}

.cu-confirm-video-duration {
    position: absolute;
    right: 6px;
    bottom: 5px;
    padding: 1px 5px;
    border-radius: 4px;
    background: rgba(0, 0, 0, 0.58);
    color: #ffffff;
    font-size: 11px;
    line-height: 15px;
    pointer-events: none;
}

.cu-confirm-preview-text {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.52;
    color: var(--text_secondary, rgba(0, 0, 0, 0.54));
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    overflow: hidden;
    word-break: break-word;
    user-select: text;
}

body[q-theme="dark"] .cu-confirm-preview-text {
    color: var(--text_secondary, rgba(255, 255, 255, 0.64));
}

.cu-confirm-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 18px;
}

.cu-confirm-btn {
    min-width: 74px;
    height: 30px;
    padding: 0 15px;
    border-radius: 6px;
    font-family: inherit;
    font-size: 13px;
    font-weight: 500;
    line-height: 28px;
    cursor: pointer;
    transition: background-color 0.14s ease, border-color 0.14s ease, filter 0.14s ease;
    box-sizing: border-box;
}

.cu-confirm-btn:focus-visible {
    outline: 2px solid var(--brand_standard, #0099ff);
    outline-offset: 1px;
}

.cu-confirm-btn--cancel {
    border: 1px solid var(--border_primary, rgba(0, 0, 0, 0.12));
    background: transparent;
    color: var(--text_primary, #1f2329);
}

.cu-confirm-btn--cancel:hover {
    background: var(--overlay_hover, rgba(0, 0, 0, 0.05));
}

.cu-confirm-btn--cancel:active {
    background: var(--overlay_pressed, rgba(0, 0, 0, 0.1));
}

body[q-theme="dark"] .cu-confirm-btn--cancel {
    border-color: rgba(255, 255, 255, 0.16);
    color: var(--text_primary, rgba(255, 255, 255, 0.9));
}

body[q-theme="dark"] .cu-confirm-btn--cancel:hover {
    background: rgba(255, 255, 255, 0.08);
}

body[q-theme="dark"] .cu-confirm-btn--cancel:active {
    background: rgba(255, 255, 255, 0.13);
}

.cu-confirm-btn--primary {
    border: 1px solid transparent;
    background: var(--brand_standard, #0099ff);
    color: #ffffff;
}

.cu-confirm-btn--primary:hover {
    filter: brightness(1.06);
}

.cu-confirm-btn--primary:active {
    filter: brightness(0.93);
}

.cu-confirm-btn--danger {
    border: 1px solid transparent;
    background: var(--feedback_error, #f74c30);
    color: #ffffff;
}

.cu-confirm-btn--danger:hover {
    filter: brightness(1.06);
}

.cu-confirm-btn--danger:active {
    filter: brightness(0.92);
}

@keyframes cu-confirm-fade-in {
    from { opacity: 0; }
    to { opacity: 1; }
}

@keyframes cu-confirm-pop-in {
    from {
        opacity: 0;
        transform: translateY(4px) scale(0.96);
    }
    to {
        opacity: 1;
        transform: translateY(0) scale(1);
    }
}
`;

export interface ConfirmDialogMediaItem {
    kind: "image" | "sticker" | "video";
    src: string;
    fallbackSrcs?: string[];
    badgeText?: string;
}

export interface ConfirmDialogOptions {
    title: string;
    message: string;
    preview?: string;
    fallbackPreview?: string;
    mediaItems?: ConfirmDialogMediaItem[];
    confirmText?: string;
    cancelText?: string;
    danger?: boolean;
}

let styleHandle: CloverStyleHandle | null = null;
let dismissCurrent: (() => void) | null = null;

function ensureDialogStyle(): void {
    if (styleHandle?.element?.isConnected)
        return;
    styleHandle?.();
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

function buildMediaElement(
    items: ConfirmDialogMediaItem[],
    onAllFailed: () => void,
): HTMLElement | null {
    const validItems = items.filter(it => Boolean(it.src?.trim()));
    if (validItems.length === 0) {
        return null;
    }

    const visibleItems = validItems.slice(0, 4);
    const overflowCount = Math.max(0, validItems.length - visibleItems.length);
    let remainingAlive = visibleItems.length;

    const handleCellFailed = (cellEl: HTMLElement, rootEl: HTMLElement): void => {
        cellEl.remove();
        remainingAlive -= 1;
        if (remainingAlive <= 0) {
            rootEl.remove();
            onAllFailed();
        }
    };

    const bindImageWithFallbacks = (
        img: HTMLImageElement,
        item: ConfirmDialogMediaItem,
        onExhausted: () => void,
    ): void => {
        const candidates = [
            item.src,
            ...(item.fallbackSrcs ?? []),
        ].filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);
        let cursor = 0;

        img.alt = "";
        img.draggable = false;
        img.decoding = "async";
        img.addEventListener("error", () => {
            cursor += 1;
            if (cursor < candidates.length) {
                img.src = candidates[cursor]!;
            }
            else {
                onExhausted();
            }
        });
        img.src = candidates[0]!;
    };

    if (visibleItems.length === 1) {
        const single = visibleItems[0];
        const wrap = document.createElement("div");
        wrap.className = single.kind === "sticker"
            ? "cu-confirm-media-sticker"
            : "cu-confirm-media-single";

        const img = document.createElement("img");
        bindImageWithFallbacks(img, single, () => {
            handleCellFailed(wrap, wrap);
        });
        wrap.append(img);

        if (single.kind === "video") {
            const playBadge = document.createElement("span");
            playBadge.className = "cu-confirm-video-play";
            playBadge.innerHTML = PLAY_ICON_SVG;
            wrap.append(playBadge);

            if (single.badgeText) {
                const durEl = document.createElement("span");
                durEl.className = "cu-confirm-video-duration";
                durEl.textContent = single.badgeText;
                wrap.append(durEl);
            }
        }
        return wrap;
    }

    const grid = document.createElement("div");
    grid.className = "cu-confirm-media-grid";

    visibleItems.forEach((item, index) => {
        const cell = document.createElement("div");
        cell.className = "cu-confirm-media-cell";

        const img = document.createElement("img");
        bindImageWithFallbacks(img, item, () => {
            handleCellFailed(cell, grid);
        });
        cell.append(img);

        if (item.kind === "video") {
            const playBadge = document.createElement("span");
            playBadge.className = "cu-confirm-video-play";
            playBadge.innerHTML = PLAY_ICON_SVG;
            cell.append(playBadge);
        }

        if (index === visibleItems.length - 1 && overflowCount > 0) {
            const moreOverlay = document.createElement("span");
            moreOverlay.className = "cu-confirm-media-more";
            moreOverlay.textContent = `+${overflowCount}`;
            cell.append(moreOverlay);
        }

        grid.append(cell);
    });

    return grid;
}

export function showConfirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
    ensureDialogStyle();
    dismissCurrent?.();

    return new Promise<boolean>(resolve => {
        let settled = false;
        let pointerDownOnBackdrop = false;
        const openedAt = performance.now();

        const backdrop = document.createElement("div");
        backdrop.className = "cu-confirm-backdrop cu-cjk-skip";
        backdrop.setAttribute("role", "dialog");
        backdrop.setAttribute("aria-modal", "true");

        const card = document.createElement("div");
        card.className = "cu-confirm-card";

        const header = document.createElement("div");
        header.className = "cu-confirm-header";

        const badge = document.createElement("span");
        badge.className = options.danger
            ? "cu-confirm-badge is-danger"
            : "cu-confirm-badge";
        badge.setAttribute("aria-hidden", "true");
        badge.innerHTML = options.danger
            ? DANGER_ICON_SVG
            : INFO_ICON_SVG;

        const titleEl = document.createElement("h3");
        titleEl.className = "cu-confirm-title";
        titleEl.textContent = options.title;

        header.append(badge, titleEl);

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "cu-confirm-close";
        closeBtn.setAttribute("aria-label", "关闭");
        closeBtn.innerHTML = CLOSE_ICON_SVG;

        const body = document.createElement("div");
        body.className = "cu-confirm-body";

        const msgEl = document.createElement("p");
        msgEl.className = "cu-confirm-message";
        msgEl.textContent = options.message;
        body.append(msgEl);

        const hasMedia = Boolean(options.mediaItems && options.mediaItems.length > 0);
        const textToShow = (options.preview ?? "").trim();
        const fallbackText = (options.fallbackPreview ?? "").trim();

        if (hasMedia || textToShow || fallbackText) {
            const previewBox = document.createElement("div");
            previewBox.className = "cu-confirm-preview";

            let previewTextEl: HTMLParagraphElement | null = null;
            const ensurePreviewText = (content: string): void => {
                if (!content) {
                    return;
                }
                if (!previewTextEl) {
                    previewTextEl = document.createElement("p");
                    previewTextEl.className = "cu-confirm-preview-text";
                    previewBox.append(previewTextEl);
                }
                previewTextEl.textContent = content;
                previewBox.title = content;
            };

            const mediaRoot = hasMedia
                ? buildMediaElement(options.mediaItems!, () => {
                        if (!textToShow && fallbackText) {
                            ensurePreviewText(fallbackText);
                        }
                        else if (!textToShow && !fallbackText) {
                            previewBox.remove();
                        }
                    })
                : null;

            if (mediaRoot) {
                previewBox.append(mediaRoot);
            }

            if (textToShow) {
                ensurePreviewText(textToShow);
            }
            else if (!mediaRoot && fallbackText) {
                ensurePreviewText(fallbackText);
            }

            if (previewBox.childElementCount > 0) {
                body.append(previewBox);
            }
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
        card.append(header, closeBtn, body, actions);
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

        closeBtn.addEventListener("click", ev => {
            ev.stopPropagation();
            finish(false);
        });
        cancelBtn.addEventListener("click", ev => {
            ev.stopPropagation();
            finish(false);
        });
        confirmBtn.addEventListener("click", ev => {
            ev.stopPropagation();
            if (!ev.isTrusted || performance.now() - openedAt < MIN_CONFIRM_ARM_MS) {
                ev.preventDefault();
                return;
            }
            finish(true);
        });
        backdrop.addEventListener("pointerdown", ev => {
            pointerDownOnBackdrop = ev.target === backdrop;
        });
        backdrop.addEventListener("click", ev => {
            if (pointerDownOnBackdrop && ev.target === backdrop) {
                finish(false);
            }
            pointerDownOnBackdrop = false;
        });

        window.addEventListener("keydown", onKeyDown, true);
        document.body.append(backdrop);

        window.requestAnimationFrame(() => {
            if (!settled) {
                cancelBtn.focus({ preventScroll: true });
            }
        });
    });
}
