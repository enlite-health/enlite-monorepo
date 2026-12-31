/**
 * AssistantsComposer — the one-line text box + send button of the assistants widget (36px growing up to ~4 lines,
 * Enter sends, Shift+Enter breaks the line). Shared by the Maria panel and the "Luz (prueba)" tab (spec 086).
 */
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { Send } from "lucide-react";
import { useTranslation } from "react-i18next";

// `inbox` is the chat screen look (spec 134): 40px box, 20px lines.
const APPEARANCES = {
  assistants: {
    minPx: 36,
    maxPx: 90, // 4 lines of 18px + padding + border
    area: "flex items-end gap-2 border-t border-gray-300 px-3 py-2.5",
    box: "box-border min-h-9 max-h-[90px] flex-1 resize-none rounded-input border border-gray-600 bg-gray-100 px-3 py-2 font-poppins text-[12.5px] leading-[18px] text-[#262626] placeholder:text-[#404040] focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60",
    send: "grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary text-white disabled:opacity-50",
  },
  inbox: {
    minPx: 40,
    maxPx: 98, // 4 lines of 20px + padding + border
    area: "flex items-end gap-2 border-t border-inbox-line px-6 py-3",
    box: "box-border min-h-10 max-h-[98px] flex-1 resize-none rounded-[20px] border border-inbox-input bg-white px-4 py-[9px] font-atkinson text-[14px] leading-[20px] text-inbox-ink placeholder:text-inbox-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-inbox-solid disabled:opacity-60",
    send: "grid h-10 w-10 shrink-0 place-items-center rounded-full bg-inbox-solid text-white disabled:opacity-50",
  },
};

interface Props {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  /** The box is focused (and re-focused) whenever this changes. */
  focusKey?: string;
  disabled?: boolean;
  sendDisabled: boolean;
  maxLength?: number;
  testIdInput?: string;
  testIdSend?: string;
  /** Accessible name and placeholder of the box; defaults to the assistants text. */
  label?: string;
  sendLabel?: string;
  appearance?: keyof typeof APPEARANCES;
}

export function AssistantsComposer({
  value,
  onChange,
  onSubmit,
  focusKey,
  disabled,
  sendDisabled,
  maxLength,
  testIdInput = "assistants-composer",
  testIdSend = "assistants-send",
  label,
  sendLabel,
  appearance = "assistants",
}: Props) {
  const look = APPEARANCES[appearance];
  const { t } = useTranslation();
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    ref.current?.focus();
  }, [focusKey]);

  // One line growing up to ~4 lines.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = `${look.minPx}px`;
    const wanted = el.scrollHeight + 2;
    el.style.height = `${Math.min(Math.max(wanted, look.minPx), look.maxPx)}px`;
  }, [value, focusKey, look]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      onSubmit();
    }
  };

  return (
    <div className={look.area}>
      <textarea
        ref={ref}
        data-testid={testIdInput}
        aria-label={label ?? t("admin.assistants.placeholder")}
        placeholder={label ?? t("admin.assistants.placeholder")}
        rows={1}
        maxLength={maxLength}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        className={look.box}
      />
      <button
        type="button"
        data-testid={testIdSend}
        aria-label={sendLabel ?? t("admin.assistants.send")}
        disabled={sendDisabled}
        onClick={onSubmit}
        className={look.send}
      >
        <Send size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
