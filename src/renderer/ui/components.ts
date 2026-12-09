import type { CloverUiButtonVariant, CloverUiContent, CloverUiTagColor } from "clover:renderer";
import { ui } from "clover:renderer";

export function createGroup(
    title: string,
    rows: HTMLElement[],
    options?: { note?: string; extra?: CloverUiContent | CloverUiContent[] },
): HTMLElement {
    return ui.components.group(title, rows, options);
}

export function createGroupAction(
    label: string,
    onClick: () => void | Promise<void>,
): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "clovernt-group__action";
    btn.textContent = label;
    btn.addEventListener("click", () => {
        void onClick();
    });
    return btn;
}

export function createTag(text: string, tone: CloverUiTagColor = "grey"): HTMLElement {
    return ui.components.tag(text, tone);
}

export function createAlert(text: string, tone?: "warn" | "error"): HTMLElement {
    return ui.components.alert({ text, tone, block: true });
}

export function createRow(options: {
    title: CloverUiContent | CloverUiContent[];
    tip?: string;
    wrapTip?: boolean;
    tail?: CloverUiContent | CloverUiContent[];
    disabled?: boolean;
}): HTMLElement {
    return ui.components.row({
        ...options,
        wrapTip: options.wrapTip ?? true,
    });
}

export function createValueRow(title: string, value: string, tip?: string): HTMLElement {
    const val = document.createElement("span");
    val.className = "clovernt-row__value";
    val.textContent = value;
    val.title = value;
    return createRow({ title, tip, tail: val });
}

export function createNativeButton(
    label: string,
    onClick: () => void | Promise<void>,
    options?: { variant?: CloverUiButtonVariant; disabled?: boolean },
): HTMLButtonElement {
    return ui.components.button(label, {
        variant: options?.variant,
        disabled: options?.disabled,
        onClick: () => {
            void onClick();
        },
    });
}

export function createToggleRow(
    title: string,
    tip: string | undefined,
    checked: boolean,
    onChange: (next: boolean) => void,
    disabled = false,
): HTMLElement {
    return createRow({
        title,
        tip,
        tail: ui.components.toggle({ checked, disabled, onChange }),
        disabled,
    });
}

export function createSelectRow<T extends string>(
    title: string,
    tip: string | undefined,
    value: T,
    options: ReadonlyArray<{ value: T; label: string }>,
    onChange: (next: T) => void,
    disabled = false,
): HTMLElement {
    return createRow({
        title,
        tip,
        tail: ui.components.select({
            value,
            options,
            disabled,
            title,
            onChange,
        }),
        disabled,
    });
}

export function createNumberRow(
    title: string,
    tip: string | undefined,
    value: number,
    bounds: { min: number; max: number; step?: number },
    onChange: (next: number) => void,
    disabled = false,
): HTMLElement {
    return createRow({
        title,
        tip,
        tail: ui.components.numberInput({
            value,
            min: bounds.min,
            max: bounds.max,
            step: bounds.step,
            disabled,
            onChange,
        }),
        disabled,
    });
}

export function createTextRow(
    title: string,
    tip: string | undefined,
    value: string,
    placeholder: string,
    onChange: (next: string) => void,
    disabled = false,
): HTMLElement {
    return createRow({
        title,
        tip,
        tail: ui.components.input({
            value,
            placeholder,
            disabled,
            onChange,
        }),
        disabled,
    });
}
