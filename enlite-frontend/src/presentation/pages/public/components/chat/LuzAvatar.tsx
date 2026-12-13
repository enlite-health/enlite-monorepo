import { Text } from '@presentation/components/atoms/Text';

const SIDE = { 32: 'h-8 w-8', 38: 'h-[38px] w-[38px]', 40: 'h-10 w-10' } as const;

// No Luz image asset exists in the repo: initials avatar (decision 7).
export function LuzAvatar({ size = 40 }: { size?: keyof typeof SIDE }) {
  return (
    <div aria-hidden="true" className={`flex ${SIDE[size]} shrink-0 items-center justify-center rounded-full bg-primary`}>
      <Text as="span" size="base" weight="semibold" color="white">L</Text>
    </div>
  );
}
