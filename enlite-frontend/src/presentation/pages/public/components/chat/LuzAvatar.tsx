import { Text } from '@presentation/components/atoms/Text';

// No Luz image asset exists in the repo: initials avatar (decision 7).
export function LuzAvatar() {
  return (
    <div aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary">
      <Text as="span" size="base" weight="semibold" color="white">L</Text>
    </div>
  );
}
