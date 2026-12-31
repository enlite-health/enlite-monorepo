import type { ButtonHTMLAttributes } from 'react';

/** 40px round icon button of the chat header and side panel; `className` carries the icon colour. */
export function RoundIconButton({ className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>): JSX.Element {
  return (
    <button
      type="button"
      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full hover:bg-inbox-soft ${className}`}
      {...props}
    />
  );
}
