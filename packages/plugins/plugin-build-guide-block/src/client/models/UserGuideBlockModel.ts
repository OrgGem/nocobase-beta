/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { BlockModel } from '@nocobase/client';
import { escapeT } from '@nocobase/flow-engine';
import React from 'react';
import { UserGuideBlock } from '../UserGuideBlock';
import { SpaceSelect } from '../components/SpaceSelect';

export class UserGuideBlockModel extends BlockModel {
  renderComponent() {
    const { spaceId } = this.props || {};
    return React.createElement(UserGuideBlock, { spaceId });
  }
}

UserGuideBlockModel.registerFlow({
  key: 'userGuideBlockSettings',
  title: escapeT('User guide block setting', { ns: 'build-guide-block' }),
  steps: {
    editUserGuide: {
      title: escapeT('Edit user guide settings', { ns: 'build-guide-block' }),
      uiSchema(ctx) {
        const t = ctx.t;
        return {
          spaceId: {
            title: t('Space'),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': SpaceSelect,
            required: true,
          },
        };
      },
      async handler(ctx, params) {
        const { spaceId } = params;
        ctx.model.setProps({
          spaceId,
        });
      },
    },
  },
});

UserGuideBlockModel.define({
  label: escapeT('User Guide'),
});
