import { Text } from '@presentation/components/atoms/Text';

export function ChatDaySeparator({ label }: { label: string }) {
  return (
    <div className="flex justify-center py-1" data-testid="chat-day-separator">
      {/* neutral-600 (7,81:1 on white), the T101 secondary-text token; Text `muted` is gray-700 (lower). */}
      <span className="rounded-full bg-neutral-100 px-3 py-0.5 text-neutral-600">
        <Text as="span" size="xs" weight="medium" color="inherit">{label}</Text>
      </span>
    </div>
  );
}
