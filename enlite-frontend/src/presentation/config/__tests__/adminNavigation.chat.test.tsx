import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppSidebar } from '@presentation/components/templates/DashboardLayout/AppSidebar/AppSidebar';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import { useAdminNavItems } from '../adminNavigation';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock('@presentation/components/features/notifications/NotificationBell', () => ({
  NotificationBell: () => null,
}));

const navItems = (permissions: string[]) => {
  useAdminAuthStore.setState({
    authzStatus: 'ready',
    authz: {
      uid: 'u', tenantId: 't', status: 'ACTIVE', permissions, countries: ['AR'], groups: [], features: {}, enforcement: 'on',
    },
  });
  return renderHook(() => useAdminNavItems()).result.current;
};

const renderSidebar = (collapsed: boolean) =>
  render(
    <MemoryRouter>
      <AppSidebar navItems={navItems(['patient_chat:join'])} userName="Canario Prueba" defaultCollapsed={collapsed} />
    </MemoryRouter>,
  );

describe('useAdminNavItems — Comunicación group with Mensajería (spec 134)', () => {
  it('nests Mensajería under an open Comunicación group', () => {
    const items = navItems(['patient_chat:join']);
    const group = items.find((item) => item.label === 'admin.nav.communication');

    expect(group?.defaultExpanded).toBe(true);
    expect(group?.subItems?.map(({ label, href }) => [label, href])).toEqual([['admin.nav.chat', '/admin/chat']]);
    expect(items.map((item) => item.label)).not.toContain('admin.nav.chat');
  });

  it('puts the group right after the home item, outside the Administración section', () => {
    const items = navItems(['patient_chat:join', 'dashboard:read', 'patient:read']);
    const at = items.findIndex((item) => item.label === 'admin.nav.communication');

    expect(items[at - 1]?.href ?? null).toBe(items.some((i) => i.href === '/admin/dashboard') ? '/admin/dashboard' : null);
    expect(items[at].sectionStart).toBeUndefined();
  });

  it('has no Comunicación group without patient_chat:join', () => {
    expect(navItems(['patient:read']).map((item) => item.label)).not.toContain('admin.nav.communication');
  });

  it('shows Mensajería without a click in the open sidebar', () => {
    renderSidebar(false);

    expect(screen.getByRole('link', { name: 'admin.nav.chat' })).toHaveAttribute('href', '/admin/chat');
    expect(screen.getByRole('link', { name: 'admin.nav.chat' }).querySelector('svg')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'admin.nav.communication' }));
    expect(screen.queryByRole('link', { name: 'admin.nav.chat' })).toBeNull();
  });

  it('still reaches the chat from the collapsed sidebar', () => {
    renderSidebar(true);

    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toContain('/admin/chat');
  });
});
