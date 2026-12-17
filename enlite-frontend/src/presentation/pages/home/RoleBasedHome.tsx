import { Navigate } from 'react-router-dom';
import { WorkerHome } from './WorkerHome';
import { useRootEntryDestination } from '@presentation/hooks/useRootEntryDestination';

export function RoleBasedHome() {
  const entry = useRootEntryDestination();
  if (entry.status === 'checking') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background" data-testid="root-entry-checking">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }
  if (entry.to) return <Navigate to={entry.to} replace />;
  return <WorkerHome />;
}
