import { Heading } from '@presentation/components/atoms/Heading';
import { PageContainer } from '@presentation/components/atoms/PageContainer';
import { Text } from '@presentation/components/atoms/Text';

interface NoAccessNoticeProps {
  testId: string;
  title: string;
  message: string;
  messageColor: 'primary' | 'tertiary';
}

/** Page shown to an actor without the cell of the screen. */
export function NoAccessNotice({ testId, title, message, messageColor }: NoAccessNoticeProps): JSX.Element {
  return (
    <PageContainer>
      <div data-testid={testId} role="alert" className="space-y-1">
        <Heading level={1}>{title}</Heading>
        <Text size="sm" color={messageColor}>{message}</Text>
      </div>
    </PageContainer>
  );
}
