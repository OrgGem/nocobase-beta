// SPDX-License-Identifier: Apache-2.0

import { theme } from 'antd';
import React, { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';

const SETTINGS_SEARCH_ID = 'settings-sidebar-search';
const DROPDOWN_SEARCH_ID = 'settings-dropdown-search';
const SIDEBAR_MENU_ITEM_SELECTOR = '.ant-menu-item, .ant-menu-submenu';
const SIDEBAR_DIVIDER_CLASS = 'ant-menu-item-divider';
const DROPDOWN_MENU_ITEM_SELECTOR = '.ant-dropdown-menu-item, .ant-dropdown-menu-submenu';
const DROPDOWN_DIVIDER_CLASS = 'ant-dropdown-menu-item-divider';
const SETTINGS_PATH_RE = /(?:^|\/)admin\/settings(?:\/|$)/;
const SIDER_ATTR = 'data-advance-settings-search-sider';
const DROPDOWN_ATTR = 'data-advance-settings-search-dropdown';
export const DEFAULT_SETTINGS_SEARCH_ICON = 'SearchOutlined';

export function resolveSettingsSearchIcon(rawIcon: unknown): string {
  if (rawIcon === null) {
    return '';
  }
  return typeof rawIcon === 'string' ? rawIcon : DEFAULT_SETTINGS_SEARCH_ICON;
}

export type SettingsSearchConfig = {
  enabled?: boolean;
  icon?: React.ReactNode;
};

export const SettingsSearchConfigContext = React.createContext<SettingsSearchConfig | undefined>(undefined);

type DisplayStyle = { value: string; priority: string };

type DisplayController = {
  restoreDisplay: () => void;
  filterMenu: (menu: HTMLElement, rawQuery: string, itemSelector: string, dividerClass: string) => void;
};

type SearchBoxTheme = {
  paddingSM: number;
  paddingXS: number;
  colorBorder: string;
  colorBgContainer: string;
  colorText: string;
  colorTextSecondary: string;
  colorPrimary: string;
};

type SearchBoxOptions = {
  id: string;
  iconTestId: string;
  placeholder: string;
  label: string;
  initialValue: string;
  showIcon: boolean;
  themeTokens: SearchBoxTheme;
  isDropdown?: boolean;
  onInput: (value: string) => void;
  getMenu: () => HTMLElement | null;
  itemSelector: string;
};

function normalizeSearchText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

function matchesSearchTerm(rawText: string, rawTerm: string, foldedTerm: string, termHasDiacritics: boolean): boolean {
  if (!rawText) {
    return false;
  }
  const lower = rawText.toLowerCase();
  if (lower.includes(rawTerm)) {
    return true;
  }
  return !termHasDiacritics && normalizeSearchText(lower).includes(foldedTerm);
}

function createDisplayController(): DisplayController {
  const originalDisplay = new Map<HTMLElement, DisplayStyle>();

  const restoreDisplay = () => {
    originalDisplay.forEach(({ value, priority }, element) => {
      if (value) {
        element.style.setProperty('display', value, priority);
      } else {
        element.style.removeProperty('display');
      }
    });
    originalDisplay.clear();
  };

  const setVisible = (element: HTMLElement, visible: boolean) => {
    let original = originalDisplay.get(element);
    if (!original) {
      original = {
        value: element.style.getPropertyValue('display'),
        priority: element.style.getPropertyPriority('display'),
      };
      originalDisplay.set(element, original);
    }
    if (visible && !original.value) {
      element.style.removeProperty('display');
    } else {
      element.style.setProperty('display', visible ? original.value : 'none', original.priority);
    }
  };

  const filterMenu = (menu: HTMLElement, rawQuery: string, itemSelector: string, dividerClass: string) => {
    const rawTerm = rawQuery.toLowerCase().trim();
    if (!rawTerm) {
      restoreDisplay();
      return;
    }

    const foldedTerm = normalizeSearchText(rawTerm);
    const termHasDiacritics = foldedTerm !== rawTerm;

    menu.querySelectorAll<HTMLElement>(itemSelector).forEach((item) => {
      const itemLabel = item.textContent || '';
      const title = item.getAttribute('title') || '';
      const matched =
        matchesSearchTerm(itemLabel, rawTerm, foldedTerm, termHasDiacritics) ||
        matchesSearchTerm(title, rawTerm, foldedTerm, termHasDiacritics);
      setVisible(item, matched);
    });

    // Show a divider only when visible items exist both before and after it without consecutive dividers.
    const children = Array.from(menu.children).filter((child): child is HTMLElement => child instanceof HTMLElement);
    let lastVisibleIndex = -1;
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i];
      if (child.matches(itemSelector) && child.style.display !== 'none') {
        lastVisibleIndex = i;
        break;
      }
    }

    let hasVisibleInGroup = false;
    children.forEach((child, index) => {
      if (child.classList.contains(dividerClass)) {
        const visible = hasVisibleInGroup && index < lastVisibleIndex;
        setVisible(child, visible);
        if (visible) {
          hasVisibleInGroup = false;
        }
        return;
      }
      if (child.matches(itemSelector) && child.style.display !== 'none') {
        hasVisibleInGroup = true;
      }
    });
  };

  return { restoreDisplay, filterMenu };
}

/** Both client runtimes render the settings menu next to the settings page header. */
function findSettingsMenu(): HTMLElement | null {
  const sidebars = document.querySelectorAll<HTMLElement>('.ant-layout-sider');
  for (const sidebar of sidebars) {
    const content = sidebar.nextElementSibling;
    if (!content?.classList.contains('ant-layout-content')) continue;
    if (
      !Array.from(content.children).some(
        (child) =>
          child.classList.contains('ant-page-header') || child.classList.contains('ant-page-header-no-children'),
      )
    ) {
      continue;
    }

    const children = Array.from(sidebar.children).find((child) =>
      child.classList.contains('ant-layout-sider-children'),
    );
    const menu = Array.from(children?.children || []).find((child) => child.classList.contains('ant-menu'));
    if (menu instanceof HTMLElement) return menu;
  }
  return null;
}

function getDropdownMenuItems(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement &&
      (child.classList.contains('ant-dropdown-menu-item') || child.classList.contains('ant-dropdown-menu-submenu')),
  );
}

function hasPluginSettingsLink(items: HTMLElement[]): boolean {
  return items.some((item) =>
    Array.from(item.querySelectorAll<HTMLAnchorElement>('a[href]')).some((link) =>
      SETTINGS_PATH_RE.test(link.getAttribute('href') || ''),
    ),
  );
}

/** Finds the topbar plugin settings dropdown menu in both client-v1 and client-v2 runtimes. */
function findPluginSettingsDropdownMenu(): HTMLElement | null {
  const button = document.querySelector<HTMLElement>('[data-testid="plugin-settings-button"]');
  if (!button) {
    return null;
  }

  const dropdowns = Array.from(document.querySelectorAll<HTMLElement>('.ant-dropdown'));
  let hiddenMatch: HTMLElement | null = null;
  const visibleFallbackMenus: HTMLElement[] = [];

  for (const dropdown of dropdowns) {
    const menu = Array.from(dropdown.children).find(
      (child): child is HTMLElement =>
        child instanceof HTMLElement &&
        child.classList.contains('ant-dropdown-menu') &&
        !child.classList.contains('ant-dropdown-menu-sub'),
    );
    if (!menu) continue;

    const items = getDropdownMenuItems(menu);
    if (items.length === 0) continue;

    const isVisible = !dropdown.classList.contains('ant-dropdown-hidden');
    if (hasPluginSettingsLink(items)) {
      if (isVisible) {
        return menu;
      }
      if (!hiddenMatch) {
        hiddenMatch = menu;
      }
    } else if (isVisible) {
      visibleFallbackMenus.push(menu);
    }
  }

  if (hiddenMatch) {
    return hiddenMatch;
  }

  // Fallback when all visible plugin settings entries are external links without /admin/settings hrefs.
  const trigger = button.closest<HTMLElement>('.ant-dropdown-trigger') || button;
  if (trigger.classList.contains('ant-dropdown-open') && visibleFallbackMenus.length === 1) {
    return visibleFallbackMenus[0];
  }

  return null;
}

function getVisibleMenuItems(menu: HTMLElement | null, itemSelector: string): HTMLElement[] {
  if (!menu) return [];
  return Array.from(menu.querySelectorAll<HTMLElement>(itemSelector)).filter((item) => item.style.display !== 'none');
}

function activateMenuItem(item: HTMLElement): void {
  const target =
    item.querySelector<HTMLElement>('a[href]') ||
    item.querySelector<HTMLElement>('.ant-dropdown-menu-title-content > *') ||
    item;
  target.click();
}

function createSearchBoxElement(options: SearchBoxOptions): {
  box: HTMLElement;
  input: HTMLInputElement;
  icon: HTMLSpanElement;
} {
  const {
    id,
    iconTestId,
    placeholder,
    label,
    initialValue,
    showIcon,
    themeTokens,
    isDropdown = false,
    onInput,
    getMenu,
    itemSelector,
  } = options;
  const { paddingSM, paddingXS, colorBorder, colorBgContainer, colorText, colorTextSecondary, colorPrimary } =
    themeTokens;

  const box = document.createElement('search');
  box.id = id;
  box.style.padding = `${paddingXS}px ${paddingSM}px`;
  box.style.boxSizing = 'border-box';
  if (isDropdown) {
    box.addEventListener('click', (event) => {
      event.stopPropagation();
    });
  }

  const wrapper = document.createElement('div');
  wrapper.style.position = 'relative';

  const input = document.createElement('input');
  input.type = 'search';
  input.placeholder = placeholder;
  input.setAttribute('aria-label', label);
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('autocapitalize', 'none');
  input.spellcheck = false;
  input.value = initialValue;
  input.style.cssText = [
    'width: 100%',
    showIcon ? 'padding: 4px 28px 4px 8px' : 'padding: 4px 8px',
    'border: 1px solid',
    'border-radius: 6px',
    'outline: none',
    'font-size: 14px',
    'box-sizing: border-box',
  ].join(';');
  input.style.borderColor = colorBorder;
  input.style.background = colorBgContainer;
  input.style.color = colorText;
  input.addEventListener('focus', () => {
    input.style.borderColor = colorPrimary;
    input.style.outline = `2px solid ${colorPrimary}`;
    input.style.outlineOffset = '-1px';
  });
  input.addEventListener('blur', () => {
    input.style.borderColor = colorBorder;
    input.style.outline = 'none';
    input.style.outlineOffset = '';
  });
  input.addEventListener('input', () => {
    onInput(input.value);
    const currentMenu = getMenu();
    if (currentMenu) {
      currentMenu.scrollTop = 0;
    }
  });
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) {
      return;
    }
    if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      event.stopPropagation();
      input.value = '';
      onInput('');
      return;
    }
    if (!isDropdown) {
      return;
    }
    if (event.key === 'ArrowDown') {
      const firstVisible = getVisibleMenuItems(getMenu(), itemSelector)[0];
      if (firstVisible) {
        event.preventDefault();
        event.stopPropagation();
        const focusTarget = firstVisible.querySelector<HTMLElement>('a[href]') || firstVisible;
        focusTarget.focus();
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      if (input.value.trim()) {
        const visibleItems = getVisibleMenuItems(getMenu(), itemSelector);
        if (visibleItems.length === 1) {
          activateMenuItem(visibleItems[0]);
        }
      }
      return;
    }
    if (event.key !== 'Escape' && event.key !== 'Tab') {
      event.stopPropagation();
    }
  });
  wrapper.appendChild(input);

  const icon = document.createElement('span');
  icon.dataset.testid = iconTestId;
  icon.setAttribute('aria-hidden', 'true');
  icon.style.cssText = [
    'position: absolute',
    'right: 8px',
    'top: 50%',
    'transform: translateY(-50%)',
    'pointer-events: none',
    'font-size: 14px',
    'line-height: 1',
    'align-items: center',
  ].join(';');
  icon.style.color = colorTextSecondary || colorText;
  icon.style.display = showIcon ? 'inline-flex' : 'none';
  wrapper.appendChild(icon);

  box.appendChild(wrapper);
  return { box, input, icon };
}

/** Adds pinned search inputs to the settings sidebar and the topbar plugin settings dropdown. */
export const SettingsSearchInjector: React.FC<React.PropsWithChildren<SettingsSearchConfig>> = ({
  children,
  enabled: enabledProp,
  icon: iconProp,
}) => {
  const context = useContext(SettingsSearchConfigContext);
  const enabled = enabledProp ?? context?.enabled ?? true;
  const resolvedIcon = iconProp !== undefined ? iconProp : context !== undefined ? context.icon : '🔍';
  const showIcon = resolvedIcon !== null && resolvedIcon !== undefined && resolvedIcon !== false && resolvedIcon !== '';
  const showIconRef = useRef(showIcon);
  showIconRef.current = showIcon;

  const { pathname } = useLocation();
  const { token } = theme.useToken();
  const { t } = useTranslation('plugin-advance-settings', { nsMode: 'fallback' });
  const placeholder = t('Search settings...');
  const sidebarLabel = t('Settings Search');
  const dropdownLabel = t('Plugin settings search');
  const sidebarSearchTermRef = useRef('');
  const dropdownSearchTermRef = useRef('');
  const sidebarInputRef = useRef<HTMLInputElement | null>(null);
  const dropdownInputRef = useRef<HTMLInputElement | null>(null);
  const [sidebarIconSlot, setSidebarIconSlot] = useState<HTMLSpanElement | null>(null);
  const [dropdownIconSlot, setDropdownIconSlot] = useState<HTMLSpanElement | null>(null);
  const isSettingsPage = SETTINGS_PATH_RE.test(pathname);
  const {
    paddingSM,
    paddingXS,
    colorBorder,
    colorBorderSecondary,
    colorBgContainer,
    colorBgElevated,
    colorText,
    colorTextSecondary,
    colorPrimary,
    borderRadiusLG,
    boxShadowSecondary,
  } = token;

  // Keep pinned layout styling in a scoped stylesheet so host React re-renders never override it.
  useEffect(() => {
    if (!enabled || typeof document === 'undefined') {
      return;
    }

    const style = document.createElement('style');
    style.dataset.advanceSettingsSearchStyle = '';
    style.textContent = `
      [${SIDER_ATTR}] > .ant-layout-sider-children {
        display: flex !important;
        flex-direction: column !important;
        box-sizing: border-box !important;
        margin-top: 0 !important;
        padding-top: 0 !important;
        min-height: 0 !important;
        overflow-anchor: none;
      }
      [${SIDER_ATTR}] > .ant-layout-sider-children > #${SETTINGS_SEARCH_ID} {
        flex: 0 0 auto !important;
        position: sticky !important;
        top: 0 !important;
        z-index: 2 !important;
        background: ${colorBgContainer};
        border-bottom: 1px solid ${colorBorderSecondary};
      }
      [${SIDER_ATTR}] > .ant-layout-sider-children > .ant-menu {
        flex: 1 1 auto !important;
        height: auto !important;
        min-height: 0 !important;
        overflow-y: auto !important;
        overflow-x: hidden !important;
        scroll-padding-top: 48px;
      }
      .ant-dropdown[${DROPDOWN_ATTR}] {
        background: ${colorBgElevated};
        border-radius: ${borderRadiusLG}px;
        box-shadow: ${boxShadowSecondary};
        overflow-anchor: none;
      }
      .ant-dropdown[${DROPDOWN_ATTR}] > #${DROPDOWN_SEARCH_ID} {
        position: sticky;
        top: 0;
        z-index: 2;
        min-width: 220px;
        background: ${colorBgElevated};
        border-top-left-radius: ${borderRadiusLG}px;
        border-top-right-radius: ${borderRadiusLG}px;
        border-bottom: 1px solid ${colorBorderSecondary};
      }
      .ant-dropdown[${DROPDOWN_ATTR}] > .ant-dropdown-menu {
        box-shadow: none !important;
        border-top-left-radius: 0 !important;
        border-top-right-radius: 0 !important;
        max-height: calc(70vh - 48px) !important;
        scroll-padding-top: 48px;
      }
    `;
    document.head.appendChild(style);

    return () => {
      style.remove();
    };
  }, [enabled, colorBgContainer, colorBgElevated, colorBorderSecondary, borderRadiusLG, boxShadowSecondary]);

  // Settings sidebar search (active on /admin/settings/* routes).
  useEffect(() => {
    if (!isSettingsPage || !enabled) {
      sidebarSearchTermRef.current = '';
      sidebarInputRef.current = null;
      setSidebarIconSlot(null);
      return;
    }

    let menu: HTMLElement | null = null;
    let sider: HTMLElement | null = null;
    let container: HTMLElement | null = null;
    const display = createDisplayController();

    const detach = () => {
      display.restoreDisplay();
      sider?.removeAttribute(SIDER_ATTR);
      container?.remove();
      sider = null;
      container = null;
      sidebarInputRef.current = null;
    };

    const filterMenuItems = () => {
      if (!menu) return;
      display.filterMenu(menu, sidebarSearchTermRef.current, SIDEBAR_MENU_ITEM_SELECTOR, SIDEBAR_DIVIDER_CLASS);
    };

    const reconcile = (mutations: MutationRecord[] = []) => {
      const nextMenu = findSettingsMenu();
      const menuChanged = nextMenu !== menu;
      if (menuChanged) {
        detach();
        menu = nextMenu;
        if (!nextMenu) {
          setSidebarIconSlot(null);
        }
      }
      const currentMenu = menu;
      if (!currentMenu?.parentElement) return;

      const nextSider = currentMenu.closest<HTMLElement>('.ant-layout-sider');
      if (sider !== nextSider) {
        sider?.removeAttribute(SIDER_ATTR);
        sider = nextSider;
      }
      sider?.setAttribute(SIDER_ATTR, '');

      if (!container) {
        const created = createSearchBoxElement({
          id: SETTINGS_SEARCH_ID,
          iconTestId: 'settings-search-icon',
          placeholder,
          label: sidebarLabel,
          initialValue: sidebarSearchTermRef.current,
          showIcon: showIconRef.current,
          themeTokens: {
            paddingSM,
            paddingXS,
            colorBorder,
            colorBgContainer,
            colorText,
            colorTextSecondary,
            colorPrimary,
          },
          onInput: (value) => {
            sidebarSearchTermRef.current = value;
            filterMenuItems();
          },
          getMenu: () => menu,
          itemSelector: SIDEBAR_MENU_ITEM_SELECTOR,
        });
        container = created.box;
        sidebarInputRef.current = created.input;
        setSidebarIconSlot(created.icon);
      }

      if (container.parentElement !== currentMenu.parentElement || container.nextElementSibling !== currentMenu) {
        currentMenu.parentElement.insertBefore(container, currentMenu);
      }
      if (
        sidebarSearchTermRef.current &&
        (menuChanged || mutations.some((mutation) => currentMenu.contains(mutation.target)))
      ) {
        filterMenuItems();
      }
    };

    reconcile();
    if (!menu) {
      setSidebarIconSlot(null);
    }
    const observer = new MutationObserver(reconcile);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      detach();
    };
  }, [
    enabled,
    isSettingsPage,
    paddingSM,
    paddingXS,
    colorBorder,
    colorBgContainer,
    colorText,
    colorTextSecondary,
    colorPrimary,
    placeholder,
    sidebarLabel,
  ]);

  // Topbar plugin settings dropdown search (active across UI pages and settings pages).
  useEffect(() => {
    if (!enabled) {
      dropdownSearchTermRef.current = '';
      dropdownInputRef.current = null;
      setDropdownIconSlot(null);
      return;
    }

    let menu: HTMLElement | null = null;
    let dropdown: HTMLElement | null = null;
    let container: HTMLElement | null = null;
    let wasHidden = false;
    let visibilityObserver: MutationObserver | null = null;
    const display = createDisplayController();

    const clearDropdownFilter = () => {
      dropdownSearchTermRef.current = '';
      if (dropdownInputRef.current) {
        dropdownInputRef.current.value = '';
      }
      display.restoreDisplay();
      if (menu) {
        menu.scrollTop = 0;
      }
    };

    const detach = () => {
      visibilityObserver?.disconnect();
      visibilityObserver = null;
      display.restoreDisplay();
      dropdown?.removeAttribute(DROPDOWN_ATTR);
      container?.remove();
      dropdown = null;
      container = null;
      wasHidden = false;
      dropdownInputRef.current = null;
    };

    const filterDropdownItems = () => {
      if (!menu) return;
      display.filterMenu(menu, dropdownSearchTermRef.current, DROPDOWN_MENU_ITEM_SELECTOR, DROPDOWN_DIVIDER_CLASS);
    };

    const observeDropdownVisibility = (targetDropdown: HTMLElement) => {
      visibilityObserver?.disconnect();
      wasHidden = targetDropdown.classList.contains('ant-dropdown-hidden');
      visibilityObserver = new MutationObserver(() => {
        const isHidden = targetDropdown.classList.contains('ant-dropdown-hidden');
        if (!wasHidden && isHidden) {
          clearDropdownFilter();
        } else if (wasHidden && !isHidden && menu) {
          menu.scrollTop = 0;
        }
        wasHidden = isHidden;
      });
      visibilityObserver.observe(targetDropdown, { attributes: true, attributeFilter: ['class'] });
    };

    const reconcile = (mutations: MutationRecord[] = []) => {
      const nextMenu = findPluginSettingsDropdownMenu();
      const menuChanged = nextMenu !== menu;
      if (menuChanged) {
        detach();
        menu = nextMenu;
        if (!nextMenu) {
          dropdownSearchTermRef.current = '';
          setDropdownIconSlot(null);
        }
      }
      const currentMenu = menu;
      if (!currentMenu?.parentElement) return;

      const nextDropdown = currentMenu.closest<HTMLElement>('.ant-dropdown');
      if (!nextDropdown) return;
      if (dropdown !== nextDropdown) {
        dropdown?.removeAttribute(DROPDOWN_ATTR);
        dropdown = nextDropdown;
        observeDropdownVisibility(dropdown);
      }
      dropdown.setAttribute(DROPDOWN_ATTR, '');

      if (!container) {
        const created = createSearchBoxElement({
          id: DROPDOWN_SEARCH_ID,
          iconTestId: 'settings-dropdown-search-icon',
          placeholder,
          label: dropdownLabel,
          initialValue: dropdownSearchTermRef.current,
          showIcon: showIconRef.current,
          themeTokens: {
            paddingSM,
            paddingXS,
            colorBorder,
            colorBgContainer,
            colorText,
            colorTextSecondary,
            colorPrimary,
          },
          isDropdown: true,
          onInput: (value) => {
            dropdownSearchTermRef.current = value;
            filterDropdownItems();
          },
          getMenu: () => menu,
          itemSelector: DROPDOWN_MENU_ITEM_SELECTOR,
        });
        container = created.box;
        dropdownInputRef.current = created.input;
        setDropdownIconSlot(created.icon);
      }

      if (container.parentElement !== currentMenu.parentElement || container.nextElementSibling !== currentMenu) {
        currentMenu.parentElement.insertBefore(container, currentMenu);
      }
      if (
        dropdownSearchTermRef.current &&
        (menuChanged || mutations.some((mutation) => currentMenu.contains(mutation.target)))
      ) {
        filterDropdownItems();
      }
    };

    reconcile();
    if (!menu) {
      setDropdownIconSlot(null);
    }
    const observer = new MutationObserver(reconcile);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      detach();
    };
  }, [
    enabled,
    paddingSM,
    paddingXS,
    colorBorder,
    colorBgContainer,
    colorText,
    colorTextSecondary,
    colorPrimary,
    placeholder,
    dropdownLabel,
  ]);

  useEffect(() => {
    const padding = showIcon ? '4px 28px 4px 8px' : '4px 8px';
    const iconDisplay = showIcon ? 'inline-flex' : 'none';
    if (sidebarInputRef.current) {
      sidebarInputRef.current.style.padding = padding;
    }
    if (sidebarIconSlot) {
      sidebarIconSlot.style.display = iconDisplay;
    }
    if (dropdownInputRef.current) {
      dropdownInputRef.current.style.padding = padding;
    }
    if (dropdownIconSlot) {
      dropdownIconSlot.style.display = iconDisplay;
    }
  }, [sidebarIconSlot, dropdownIconSlot, showIcon]);

  return (
    <>
      {children}
      {isSettingsPage && enabled && sidebarIconSlot && showIcon ? createPortal(resolvedIcon, sidebarIconSlot) : null}
      {enabled && dropdownIconSlot && showIcon ? createPortal(resolvedIcon, dropdownIconSlot) : null}
    </>
  );
};
