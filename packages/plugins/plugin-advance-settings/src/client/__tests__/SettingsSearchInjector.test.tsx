// SPDX-License-Identifier: Apache-2.0

import { ConfigProvider } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React, { useState } from 'react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsSearchInjector } from '../../shared/SettingsSearchInjector';

afterEach(cleanup);

type SettingsMenuProps = {
  entries: string[];
  testId?: string;
};

function SettingsMenu({ entries, testId = 'settings-menu' }: SettingsMenuProps) {
  return (
    <ul className="ant-menu" data-testid={testId}>
      {entries.map((entry) => (
        <li className="ant-menu-item" key={entry}>
          {entry}
        </li>
      ))}
    </ul>
  );
}

function SettingsLayout({
  children,
  headerClassName = 'ant-page-header',
}: React.PropsWithChildren<{ headerClassName?: string }>) {
  return (
    <div className="ant-layout ant-layout-has-sider">
      <aside className="ant-layout-sider" data-testid="settings-sider">
        <div className="ant-layout-sider-children">{children}</div>
      </aside>
      <main className="ant-layout-content">
        <div className={headerClassName}>Settings</div>
        <Link to="/admin/settings-other">Open similarly named page</Link>
        <Link to="/admin">Leave Settings</Link>
        <div>Settings content</div>
      </main>
    </div>
  );
}

function ShellWithSettings({ children }: React.PropsWithChildren) {
  return (
    <div className="ant-layout ant-layout-has-sider">
      <aside className="ant-layout-sider" data-testid="shell-sider">
        <div className="ant-layout-sider-children">
          <ul className="ant-menu" data-testid="shell-menu">
            <li className="ant-menu-item">Dashboard</li>
          </ul>
        </div>
      </aside>
      <div>{children}</div>
    </div>
  );
}

function SettingsRoutes() {
  return (
    <Routes>
      <Route
        path="/admin"
        element={
          <>
            <Link to="/admin/settings/general">Open Settings</Link>
            <Link to="/admin/settings-other">Open similarly named page</Link>
          </>
        }
      />
      <Route
        path="/admin/settings/:page"
        element={
          <SettingsLayout>
            <SettingsMenu entries={['General', 'Mail', 'Users']} />
          </SettingsLayout>
        }
      />
      <Route
        path="/admin/settings-other"
        element={
          <SettingsLayout>
            <SettingsMenu entries={['Other page']} />
          </SettingsLayout>
        }
      />
    </Routes>
  );
}

function renderRoutedSettings(initialPath = '/admin') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <SettingsSearchInjector>
        <SettingsRoutes />
      </SettingsSearchInjector>
    </MemoryRouter>,
  );
}

describe('SettingsSearchInjector', () => {
  it('adds search after client-side navigation into Settings and removes it after leaving', async () => {
    renderRoutedSettings();

    expect(document.getElementById('settings-sidebar-search')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Open Settings' }));
    expect(await screen.findByRole('searchbox', { name: 'Settings Search' })).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: 'Open similarly named page' }));
    await waitFor(() => expect(document.getElementById('settings-sidebar-search')).toBeNull());
  });

  it('does not treat a route with a Settings-like prefix as the Settings section', async () => {
    renderRoutedSettings('/admin/settings-other');

    await waitFor(() => expect(screen.getByText('Other page')).toBeTruthy());
    expect(document.getElementById('settings-sidebar-search')).toBeNull();
  });

  it('injects into the Settings sidebar instead of an earlier application-shell sidebar', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/settings/general']}>
        <SettingsSearchInjector>
          <ShellWithSettings>
            <SettingsRoutes />
          </ShellWithSettings>
        </SettingsSearchInjector>
      </MemoryRouter>,
    );

    const search = await screen.findByRole('searchbox', { name: 'Settings Search' });
    expect(screen.getByTestId('settings-sider').contains(search)).toBe(true);
    expect(screen.getByTestId('shell-sider').contains(search)).toBe(false);
    fireEvent.input(search, { target: { value: 'mail' } });
    expect(screen.getByTestId('shell-menu').querySelector('.ant-menu-item')?.getAttribute('style')).toBeNull();
  });

  it('works when the client router uses a basename', async () => {
    render(
      <MemoryRouter basename="/v" initialEntries={['/v/admin/settings/general']}>
        <SettingsSearchInjector>
          <SettingsRoutes />
        </SettingsSearchInjector>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('searchbox', { name: 'Settings Search' })).toBeTruthy();
  });

  it('recognizes a valid V2 PageHeader without the standard ant-page-header class', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/settings/single']}>
        <SettingsSearchInjector>
          <Routes>
            <Route
              path="/admin/settings/:page"
              element={
                <SettingsLayout headerClassName="ant-page-header-no-children">
                  <SettingsMenu entries={['General']} />
                </SettingsLayout>
              }
            />
          </Routes>
        </SettingsSearchInjector>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('searchbox', { name: 'Settings Search' })).toBeTruthy();
  });

  it('waits for a delayed Settings menu, then retains and reapplies the filter when that menu is replaced', async () => {
    function DelayedSettings() {
      const [menuVersion, setMenuVersion] = useState(0);
      const [menuVisible, setMenuVisible] = useState(false);
      const entries = menuVersion === 0 ? ['Mail', 'Users'] : ['Mail settings', 'General'];

      return (
        <div className="ant-layout ant-layout-has-sider">
          <aside key={menuVersion} className="ant-layout-sider" data-testid="settings-sider">
            <div className="ant-layout-sider-children">
              <button type="button" onClick={() => setMenuVisible(true)}>
                Mount menu
              </button>
              <button type="button" onClick={() => setMenuVersion((version) => version + 1)}>
                Replace menu
              </button>
              {menuVisible && <SettingsMenu entries={entries} />}
            </div>
          </aside>
          <main className="ant-layout-content">
            <div className="ant-page-header">Settings</div>
            <div>Settings content</div>
          </main>
        </div>
      );
    }

    render(
      <MemoryRouter initialEntries={['/admin/settings/general']}>
        <SettingsSearchInjector>
          <Routes>
            <Route path="/admin/settings/:page" element={<DelayedSettings />} />
          </Routes>
        </SettingsSearchInjector>
      </MemoryRouter>,
    );

    expect(document.getElementById('settings-sidebar-search')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mount menu' }));
    const search = await screen.findByRole('searchbox', { name: 'Settings Search' });
    fireEvent.input(search, { target: { value: 'mail' } });
    expect(screen.getByText('Mail').style.display).toBe('');
    expect(screen.getByText('Users').style.display).toBe('none');

    fireEvent.click(screen.getByRole('button', { name: 'Replace menu' }));
    await waitFor(() => {
      const replacementSearch = screen.getByRole('searchbox', { name: 'Settings Search' }) as HTMLInputElement;
      expect(replacementSearch.value).toBe('mail');
      expect(screen.getByText('Mail settings').style.display).toBe('');
      expect(screen.getByText('General').style.display).toBe('none');
    });
    expect(document.querySelectorAll('#settings-sidebar-search')).toHaveLength(1);
  });

  it('restores original inline display values when the filter is cleared', async () => {
    function ProviderUnmountHarness() {
      const [providerMounted, setProviderMounted] = useState(true);

      return (
        <>
          {providerMounted && (
            <SettingsSearchInjector>
              <button type="button" onClick={() => setProviderMounted(false)}>
                Remove search provider
              </button>
            </SettingsSearchInjector>
          )}
          <div className="ant-layout ant-layout-has-sider">
            <aside className="ant-layout-sider" data-testid="settings-sider">
              <div className="ant-layout-sider-children">
                <SettingsMenu entries={['Mail', 'Users']} />
              </div>
            </aside>
            <main className="ant-layout-content">
              <div className="ant-page-header">Settings</div>
            </main>
          </div>
        </>
      );
    }

    render(
      <MemoryRouter initialEntries={['/admin/settings/general']}>
        <ProviderUnmountHarness />
      </MemoryRouter>,
    );

    const usersItem = await screen.findByText('Users');
    usersItem.style.display = 'inline-flex';
    fireEvent.input(screen.getByRole('searchbox', { name: 'Settings Search' }), {
      target: { value: 'mail' },
    });
    expect(usersItem.style.display).toBe('none');

    fireEvent.input(screen.getByRole('searchbox', { name: 'Settings Search' }), {
      target: { value: '' },
    });
    expect(usersItem.style.display).toBe('inline-flex');

    fireEvent.input(screen.getByRole('searchbox', { name: 'Settings Search' }), {
      target: { value: 'mail' },
    });
    expect(usersItem.style.display).toBe('none');

    fireEvent.click(screen.getByRole('button', { name: 'Remove search provider' }));

    expect(usersItem.isConnected).toBe(true);
    expect(usersItem.style.display).toBe('inline-flex');
    expect(document.getElementById('settings-sidebar-search')).toBeNull();
  });

  it('toggles search visibility and restores filtered menu items when disabled', async () => {
    function ToggleHarness() {
      const [enabled, setEnabled] = useState(true);

      return (
        <SettingsSearchInjector enabled={enabled}>
          <button type="button" onClick={() => setEnabled((prev) => !prev)}>
            Toggle search
          </button>
          <SettingsLayout>
            <SettingsMenu entries={['Mail', 'Users']} />
          </SettingsLayout>
        </SettingsSearchInjector>
      );
    }

    render(
      <MemoryRouter initialEntries={['/admin/settings/general']}>
        <ToggleHarness />
      </MemoryRouter>,
    );

    const usersItem = await screen.findByText('Users');
    const search = await screen.findByRole('searchbox', { name: 'Settings Search' });
    fireEvent.input(search, { target: { value: 'mail' } });
    expect(usersItem.style.display).toBe('none');

    fireEvent.click(screen.getByRole('button', { name: 'Toggle search' }));
    await waitFor(() => expect(document.getElementById('settings-sidebar-search')).toBeNull());
    expect(usersItem.style.display).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Toggle search' }));
    const reopenedSearch = (await screen.findByRole('searchbox', { name: 'Settings Search' })) as HTMLInputElement;
    expect(reopenedSearch.value).toBe('');
  });

  it('renders a custom search icon without resetting the active filter and supports clearing the icon', async () => {
    function IconHarness() {
      const [iconKey, setIconKey] = useState<'first' | 'second' | 'none'>('first');
      const iconNode =
        iconKey === 'none' ? null : <span data-testid={`custom-icon-${iconKey}`}>{iconKey.toUpperCase()}</span>;

      return (
        <SettingsSearchInjector icon={iconNode}>
          <button type="button" onClick={() => setIconKey('second')}>
            Switch icon
          </button>
          <button type="button" onClick={() => setIconKey('none')}>
            Clear icon
          </button>
          <SettingsLayout>
            <SettingsMenu entries={['Mail', 'Users']} />
          </SettingsLayout>
        </SettingsSearchInjector>
      );
    }

    render(
      <MemoryRouter initialEntries={['/admin/settings/general']}>
        <IconHarness />
      </MemoryRouter>,
    );

    const search = (await screen.findByRole('searchbox', { name: 'Settings Search' })) as HTMLInputElement;
    expect(await screen.findByTestId('custom-icon-first')).toBeTruthy();
    expect(search.style.paddingRight).toBe('28px');

    fireEvent.input(search, { target: { value: 'mail' } });
    expect(screen.getByText('Users').style.display).toBe('none');

    fireEvent.click(screen.getByRole('button', { name: 'Switch icon' }));
    expect(await screen.findByTestId('custom-icon-second')).toBeTruthy();
    expect(search.value).toBe('mail');
    expect(screen.getByText('Users').style.display).toBe('none');

    fireEvent.click(screen.getByRole('button', { name: 'Clear icon' }));
    await waitFor(() => expect(screen.queryByTestId('custom-icon-second')).toBeNull());
    expect(screen.getByTestId('settings-search-icon').style.display).toBe('none');
    expect(search.style.paddingRight).toBe('8px');
  });

  it('drops the detached icon slot if theme tokens change while the Settings menu is temporarily absent', async () => {
    function ThemeAndMenuHarness() {
      const [showMenu, setShowMenu] = useState(true);
      const [primary, setPrimary] = useState('#1677ff');

      return (
        <ConfigProvider theme={{ token: { colorPrimary: primary } }}>
          <SettingsSearchInjector icon={<span data-testid="portal-search-icon">ICON</span>}>
            <button
              type="button"
              onClick={() => {
                setShowMenu(false);
                setPrimary('#00b96b');
              }}
            >
              Unmount menu and switch theme
            </button>
            <SettingsLayout>{showMenu && <SettingsMenu entries={['General']} />}</SettingsLayout>
          </SettingsSearchInjector>
        </ConfigProvider>
      );
    }

    render(
      <MemoryRouter initialEntries={['/admin/settings/general']}>
        <ThemeAndMenuHarness />
      </MemoryRouter>,
    );

    const mountedIcon = await screen.findByTestId('portal-search-icon');
    expect(document.body.contains(mountedIcon)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Unmount menu and switch theme' }));
    await waitFor(() => expect(document.getElementById('settings-sidebar-search')).toBeNull());
    expect(mountedIcon.isConnected).toBe(false);
    expect(mountedIcon.parentElement?.childElementCount ?? 0).toBe(0);
  });

  it('pins the settings sidebar search to the top via scoped styles, resets scroll on filter, and cleans up on leave', async () => {
    renderRoutedSettings('/admin/settings/general');

    const search = (await screen.findByRole('searchbox', { name: 'Settings Search' })) as HTMLInputElement;
    const sider = screen.getByTestId('settings-sider');
    const menu = screen.getByTestId('settings-menu');
    const style = document.head.querySelector('style[data-advance-settings-search-style]');

    expect(sider.hasAttribute('data-advance-settings-search-sider')).toBe(true);
    expect(style?.textContent).toContain('position: sticky !important');
    expect(style?.textContent).toContain('flex-direction: column !important');
    expect(style?.textContent).toContain('overflow-y: auto !important');

    menu.scrollTop = 240;
    fireEvent.input(search, { target: { value: 'mail' } });
    expect(menu.scrollTop).toBe(0);

    fireEvent.click(screen.getByRole('link', { name: 'Leave Settings' }));
    await waitFor(() => expect(document.getElementById('settings-sidebar-search')).toBeNull());
    expect(sider.hasAttribute('data-advance-settings-search-sider')).toBe(false);
  });

  it('hides leading, trailing, and consecutive dividers cleanly and supports Vietnamese diacritic-insensitive search', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/settings/general']}>
        <SettingsSearchInjector>
          <SettingsLayout>
            <ul className="ant-menu" data-testid="settings-menu">
              <li className="ant-menu-item">Plugin manager</li>
              <li className="ant-menu-item-divider" data-testid="divider-1" />
              <li className="ant-menu-item">Cài đặt nâng cao</li>
              <li className="ant-menu-item-divider" data-testid="divider-2" />
              <li className="ant-menu-item">Workflow</li>
            </ul>
          </SettingsLayout>
        </SettingsSearchInjector>
      </MemoryRouter>,
    );

    const search = await screen.findByRole('searchbox', { name: 'Settings Search' });
    fireEvent.input(search, { target: { value: 'cai dat' } });

    expect(screen.getByText('Cài đặt nâng cao').style.display).toBe('');
    expect(screen.getByText('Plugin manager').style.display).toBe('none');
    expect(screen.getByText('Workflow').style.display).toBe('none');
    expect(screen.getByTestId('divider-1').style.display).toBe('none');
    expect(screen.getByTestId('divider-2').style.display).toBe('none');

    fireEvent.input(search, { target: { value: 'o' } });
    expect(screen.getByText('Plugin manager').style.display).toBe('none');
    expect(screen.getByText('Cài đặt nâng cao').style.display).toBe('');
    expect(screen.getByText('Workflow').style.display).toBe('');
    expect(screen.getByTestId('divider-1').style.display).toBe('none');
    expect(screen.getByTestId('divider-2').style.display).toBe('');
  });

  it('injects a pinned quick-filter search into the plugin settings dropdown on UI pages and ignores other dropdowns', async () => {
    const onMenuClick = vi.fn();
    const onWorkflowClick = vi.fn((event: React.MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
    });

    function UIPageWithDropdowns() {
      const [dropdownMounted, setDropdownMounted] = useState(false);
      const [hidden, setHidden] = useState(false);
      const [enabled, setEnabled] = useState(true);

      return (
        <SettingsSearchInjector enabled={enabled} icon={<span data-testid="dd-icon">ICON</span>}>
          <header>
            <span className={`ant-dropdown-trigger ${dropdownMounted && !hidden ? 'ant-dropdown-open' : ''}`}>
              <button
                type="button"
                data-testid="plugin-settings-button"
                onClick={() => {
                  setDropdownMounted(true);
                  setHidden(false);
                }}
              >
                Plugin settings
              </button>
            </span>
            <button type="button" onClick={() => setHidden((prev) => !prev)}>
              Toggle dropdown hidden
            </button>
            <button type="button" onClick={() => setEnabled((prev) => !prev)}>
              Toggle search enabled
            </button>
          </header>

          {/* Unrelated User Center dropdown should never receive a search box */}
          <div className="ant-dropdown" data-testid="user-center-dropdown">
            <ul className="ant-dropdown-menu ant-dropdown-menu-root">
              <li className="ant-dropdown-menu-item">Edit profile</li>
              <li className="ant-dropdown-menu-item">Switch role</li>
            </ul>
          </div>

          {dropdownMounted && (
            <div
              className={`ant-dropdown ${hidden ? 'ant-dropdown-hidden' : ''}`}
              data-testid="plugin-settings-dropdown"
            >
              <ul
                className="ant-dropdown-menu ant-dropdown-menu-root"
                data-testid="plugin-settings-dropdown-menu"
                onClick={onMenuClick}
              >
                <li className="ant-dropdown-menu-item">
                  <a href="/v/admin/settings/plugin-manager" onClick={(e) => e.preventDefault()}>
                    Plugin manager
                  </a>
                </li>
                <li className="ant-dropdown-menu-item-divider" data-testid="dd-divider" />
                <li className="ant-dropdown-menu-item">
                  <a href="/v/admin/settings/advance-settings" onClick={(e) => e.preventDefault()}>
                    Cài đặt nâng cao
                  </a>
                </li>
                <li className="ant-dropdown-menu-item">
                  <a href="/v/admin/settings/workflow" onClick={onWorkflowClick}>
                    Workflow
                  </a>
                </li>
              </ul>
            </div>
          )}
        </SettingsSearchInjector>
      );
    }

    render(
      <MemoryRouter initialEntries={['/admin/page-1']}>
        <UIPageWithDropdowns />
      </MemoryRouter>,
    );

    expect(document.getElementById('settings-sidebar-search')).toBeNull();
    expect(document.getElementById('settings-dropdown-search')).toBeNull();
    expect(screen.getByTestId('user-center-dropdown').querySelector('#settings-dropdown-search')).toBeNull();

    fireEvent.click(screen.getByTestId('plugin-settings-button'));

    const search = (await screen.findByRole('searchbox', { name: 'Plugin settings search' })) as HTMLInputElement;
    const dropdown = screen.getByTestId('plugin-settings-dropdown');
    const dropdownMenu = screen.getByTestId('plugin-settings-dropdown-menu');
    const searchBox = document.getElementById('settings-dropdown-search');

    expect(dropdown.hasAttribute('data-advance-settings-search-dropdown')).toBe(true);
    expect(searchBox?.parentElement).toBe(dropdown);
    expect(searchBox?.nextElementSibling).toBe(dropdownMenu);
    expect(screen.getByTestId('user-center-dropdown').querySelector('#settings-dropdown-search')).toBeNull();
    expect(await screen.findByTestId('dd-icon')).toBeTruthy();

    // Clicking inside the dropdown search box does not trigger dropdown menu click.
    fireEvent.click(search);
    expect(onMenuClick).not.toHaveBeenCalled();

    // Filters dropdown items (including Vietnamese without diacritics) and hides dangling divider.
    dropdownMenu.scrollTop = 180;
    fireEvent.input(search, { target: { value: 'cai dat' } });
    expect(dropdownMenu.scrollTop).toBe(0);
    expect(screen.getByText('Cài đặt nâng cao').closest('li')?.style.display).toBe('');
    expect(screen.getByText('Plugin manager').closest('li')?.style.display).toBe('none');
    expect(screen.getByText('Workflow').closest('li')?.style.display).toBe('none');
    expect(screen.getByTestId('dd-divider').style.display).toBe('none');

    // Escape clears the active filter instead of leaving items hidden.
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search.value).toBe('');
    expect(screen.getByText('Workflow').closest('li')?.style.display).toBe('');

    // Enter while composing does not activate the unique match; non-composing Enter does.
    fireEvent.input(search, { target: { value: 'work' } });
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true });
    expect(onWorkflowClick).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: 'Enter', isComposing: false });
    expect(onWorkflowClick).toHaveBeenCalledTimes(1);

    // ArrowDown focuses the first visible matching link.
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Workflow' }));

    // Hiding the dropdown resets the filter and restores all items for the next open.
    fireEvent.click(screen.getByRole('button', { name: 'Toggle dropdown hidden' }));
    await waitFor(() => {
      expect(search.value).toBe('');
      expect(screen.getByText('Plugin manager').closest('li')?.style.display).toBe('');
    });

    // Disabling settings search removes the dropdown search box and attribute cleanly.
    fireEvent.click(screen.getByRole('button', { name: 'Toggle dropdown hidden' }));
    fireEvent.click(screen.getByRole('button', { name: 'Toggle search enabled' }));
    await waitFor(() => expect(document.getElementById('settings-dropdown-search')).toBeNull());
    expect(dropdown.hasAttribute('data-advance-settings-search-dropdown')).toBe(false);
  });

  it('renders custom icons in both the settings sidebar and plugin dropdown simultaneously without resetting filters', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/settings/general']}>
        <SettingsSearchInjector icon={<span data-testid="shared-search-icon">S</span>}>
          <button type="button" data-testid="plugin-settings-button">
            Settings
          </button>
          <SettingsLayout>
            <SettingsMenu entries={['Mail', 'Users']} />
          </SettingsLayout>
          <div className="ant-dropdown" data-testid="plugin-settings-dropdown">
            <ul className="ant-dropdown-menu ant-dropdown-menu-root">
              <li className="ant-dropdown-menu-item">
                <a href="/admin/settings/workflow">Workflow</a>
              </li>
              <li className="ant-dropdown-menu-item">
                <a href="/admin/settings/users-permissions">Users &amp; Permissions</a>
              </li>
            </ul>
          </div>
        </SettingsSearchInjector>
      </MemoryRouter>,
    );

    const sidebarSearch = await screen.findByRole('searchbox', { name: 'Settings Search' });
    const dropdownSearch = await screen.findByRole('searchbox', { name: 'Plugin settings search' });

    expect(screen.getAllByTestId('shared-search-icon')).toHaveLength(2);

    fireEvent.input(sidebarSearch, { target: { value: 'mail' } });
    fireEvent.input(dropdownSearch, { target: { value: 'work' } });

    expect(screen.getByText('Users').style.display).toBe('none');
    expect(screen.getByText('Users & Permissions').closest('li')?.style.display).toBe('none');
    expect(screen.getByText('Workflow').closest('li')?.style.display).toBe('');
  });
});
