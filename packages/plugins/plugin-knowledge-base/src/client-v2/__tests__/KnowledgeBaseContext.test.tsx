// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { Menu } from 'antd';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeBaseContext } from '../KnowledgeBaseContext';

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('KnowledgeBaseContext', () => {
  it('renders a single book icon when mounted inside the chatbox AddContextButton menu', () => {
    const MenuComponent = KnowledgeBaseContext.menu?.Component;
    expect(MenuComponent).toBeDefined();

    const { container } = render(
      <Menu
        items={[
          {
            key: KnowledgeBaseContext.name || 'knowledge-base',
            icon: KnowledgeBaseContext.menu?.icon,
            label: MenuComponent ? <MenuComponent /> : null,
          },
        ]}
      />,
    );

    expect(screen.getByText('Knowledge base')).toBeTruthy();
    expect(container.querySelectorAll('[aria-label="book"]')).toHaveLength(1);
  });

  it('keeps the book icon on selected context tags', () => {
    const TagComponent = KnowledgeBaseContext.tag?.Component;
    expect(TagComponent).toBeDefined();

    const { container } = render(
      TagComponent ? <TagComponent item={{ type: 'knowledge-base', uid: 'kb-1', title: 'Product Docs' }} /> : <div />,
    );

    expect(screen.getByText('Product Docs')).toBeTruthy();
    expect(container.querySelectorAll('[aria-label="book"]')).toHaveLength(1);
  });
});
