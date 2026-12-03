// SPDX-License-Identifier: Apache-2.0

import { Popover as AntdPopover, type PopoverProps } from 'antd';
import React, { useCallback, useRef } from 'react';

const zIndexContext = React.createContext(1050);

const useZIndexContext = () => React.useContext(zIndexContext);

function isTargetInPopover(target: EventTarget | null): boolean {
  let node = target instanceof Node ? target : null;
  while (node) {
    if (node instanceof Element && node.classList.contains('popover-with-stop-propagation')) {
      return true;
    }
    node = node.parentNode;
  }
  return false;
}

export const StablePopover: React.FC<PopoverProps> = (props) => {
  const parentZIndex = useZIndexContext();
  const zIndex = Math.max(parentZIndex + 10, 1100);
  const targetRef = useRef<EventTarget | null>(null);
  const { onOpenChange: propOnOpenChange } = props;

  const handleMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    targetRef.current = event.target;
  }, []);

  const handleOpenChange = useCallback(
    (open: boolean) => {
      setTimeout(() => {
        if (!open && targetRef.current !== null && !isTargetInPopover(targetRef.current)) {
          const clickedSelectDropdown =
            targetRef.current instanceof Element && Boolean(targetRef.current.closest('.ant-select-dropdown'));
          targetRef.current = null;
          if (clickedSelectDropdown) {
            return;
          }
        }
        targetRef.current = null;
        propOnOpenChange?.(open);
      }, 0);
    },
    [propOnOpenChange],
  );

  return (
    <div className="popover-with-stop-propagation" onMouseDown={handleMouseDown} style={{ display: 'inline-flex' }}>
      <zIndexContext.Provider value={zIndex}>
        <AntdPopover {...props} zIndex={props.zIndex ?? zIndex} onOpenChange={handleOpenChange} />
      </zIndexContext.Provider>
    </div>
  );
};
