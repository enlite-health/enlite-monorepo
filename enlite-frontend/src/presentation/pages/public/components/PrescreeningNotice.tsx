import { Button } from '@presentation/components/atoms/Button';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';

interface PrescreeningNoticeProps {
  testId: string;
  title: string;
  body: string;
  action?: { label: string; onClick: () => void; testId: string };
}

export function PrescreeningNotice({ testId, title, body, action }: PrescreeningNoticeProps) {
  return (
    <div data-testid={testId} className="flex flex-col items-start gap-4 max-w-[640px]">
      <Heading level={2} weight="semibold" color="primary">{title}</Heading>
      <Text color="muted">{body}</Text>
      {action && (
        <Button data-testid={action.testId} onClick={action.onClick}>{action.label}</Button>
      )}
    </div>
  );
}
