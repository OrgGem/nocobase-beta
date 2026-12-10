// SPDX-License-Identifier: Apache-2.0

import React, { useRef, useState, useCallback, useMemo, useEffect, useId } from 'react';
import { Tooltip } from 'antd';
import {
  ZoomInOutlined,
  ZoomOutOutlined,
  ExpandOutlined,
  ClockCircleOutlined,
  CodeOutlined,
  EditOutlined,
  BranchesOutlined,
  FunctionOutlined,
  ThunderboltOutlined,
  ApiOutlined,
  RobotOutlined,
} from '@ant-design/icons';
import { useT } from '../locale';

// ── Types ────────────────────────────────────────────

interface N8nNode {
  id: string;
  name: string;
  type: string;
  typeVersion?: number;
  position: [number, number];
  parameters?: Record<string, unknown>;
}

interface N8nConnection {
  node: string;
  type?: string;
  index?: number;
}

type ConnectionBranches = Array<Array<N8nConnection | null> | N8nConnection | null>;
type ConnectionsMap = Record<string, Record<string, ConnectionBranches | undefined> | undefined>;

interface N8nWorkflowData {
  nodes?: N8nNode[];
  connections?: ConnectionsMap;
  activeVersion?: {
    nodes?: N8nNode[];
    connections?: ConnectionsMap;
  };
  workflowData?: N8nWorkflowData;
  data?: N8nWorkflowData;
}

interface Edge {
  from: string;
  to: string;
  connectionType: string;
  fromOutputIndex: number;
  fromOutputTotal: number;
  toInputIndex: number;
}

// ── Constants ────────────────────────────────────────

const NODE_W = 160;
const NODE_H = 48;
const CANVAS_PAD = 240;
const SCALE_MIN = 0.2;
const SCALE_MAX = 3;
const SCALE_STEP = 0.15;

// ── Node type icon + color mapping ──────────────────

function getNodeMeta(type: string): { icon: React.ReactNode; color: string; bg: string } {
  const t = type.toLowerCase();
  if (t.includes('trigger') || t.includes('webhook'))
    return { icon: <ThunderboltOutlined />, color: '#fa541c', bg: '#fff2e8' };
  if (t.includes('langchain') || t.includes('agent') || t.includes('lmchat') || t.includes('openai'))
    return { icon: <RobotOutlined />, color: '#722ed1', bg: '#f9f0ff' };
  if (t.includes('code') || t.includes('function')) return { icon: <CodeOutlined />, color: '#1890ff', bg: '#e6f7ff' };
  if (t.includes('set') || t.includes('edit')) return { icon: <EditOutlined />, color: '#52c41a', bg: '#f6ffed' };
  if (t.includes('switch') || t.includes('if') || t.includes('filter'))
    return { icon: <BranchesOutlined />, color: '#722ed1', bg: '#f9f0ff' };
  if (t.includes('aggregate') || t.includes('merge') || t.includes('split'))
    return { icon: <FunctionOutlined />, color: '#eb2f96', bg: '#fff0f6' };
  if (t.includes('http') || t.includes('api') || t.includes('request'))
    return { icon: <ApiOutlined />, color: '#13c2c2', bg: '#e6fffb' };
  if (t.includes('schedule') || t.includes('cron') || t.includes('interval'))
    return { icon: <ClockCircleOutlined />, color: '#faad14', bg: '#fffbe6' };
  return { icon: <ApiOutlined />, color: '#8c8c8c', bg: '#fafafa' };
}

function shortType(type: string): string {
  return type.replace(/^n8n-nodes-base\./, '').replace(/^@[^.]+\./, '');
}

function isObjectRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

// ── Edge path (bezier) ──────────────────────────────

function horizontalEdgePath(x1: number, y1: number, x2: number, y2: number): string {
  if (x2 >= x1 - 12) {
    const ctrl = Math.max(40, Math.abs(x2 - x1) * 0.5);
    return `M${x1},${y1} C${x1 + ctrl},${y1} ${x2 - ctrl},${y2} ${x2},${y2}`;
  }
  // Loopback edge (target lies to the left of source): arc cleanly underneath intermediate nodes
  const loopY = Math.max(y1, y2) + NODE_H + 40;
  const midX = (x1 + x2) / 2;
  return `M${x1},${y1} C${x1 + 60},${y1} ${x1 + 60},${loopY} ${midX},${loopY} C${x2 - 60},${loopY} ${
    x2 - 60
  },${y2} ${x2},${y2}`;
}

function verticalEdgePath(x1: number, y1: number, x2: number, y2: number): string {
  const ctrl = Math.max(36, Math.abs(y2 - y1) * 0.5);
  const dir = y2 <= y1 ? -1 : 1;
  return `M${x1},${y1} C${x1},${y1 + dir * ctrl} ${x2},${y2 - dir * ctrl} ${x2},${y2}`;
}

function portOffsetY(baseTop: number, portIndex: number, portCount: number): number {
  if (portCount <= 1) return baseTop + NODE_H / 2;
  const clampedIdx = Math.max(0, Math.min(portIndex, portCount - 1));
  const usable = NODE_H - 16;
  return baseTop + 8 + (usable * clampedIdx) / (portCount - 1);
}

// ── Component ────────────────────────────────────────

export const WorkflowCanvas: React.FC<{ workflow: N8nWorkflowData | Record<string, unknown> | null }> = ({
  workflow,
}) => {
  const t = useT();
  const rawUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const mainArrowId = `n8n-arrow-main-${rawUid}`;
  const auxArrowId = `n8n-arrow-aux-${rawUid}`;
  const containerRef = useRef<HTMLDivElement>(null);

  // Pan/zoom state
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragStart = useRef({ x: 0, y: 0, ox: 0, oy: 0 });

  // Parse workflow data across direct workflow payloads, activeVersion wrappers, and execution.workflowData wrappers
  const wfData = useMemo<{ nodes: N8nNode[]; connections: ConnectionsMap }>(() => {
    if (!workflow || !isObjectRecord(workflow)) return { nodes: [], connections: {} };
    const raw = workflow as N8nWorkflowData;
    const candidate =
      (isObjectRecord(raw.workflowData) ? raw.workflowData : null) ||
      (isObjectRecord(raw.data) && (Array.isArray(raw.data.nodes) || isObjectRecord(raw.data.activeVersion))
        ? raw.data
        : raw);

    const activeVer = isObjectRecord(candidate.activeVersion) ? candidate.activeVersion : null;
    const rawNodes =
      Array.isArray(activeVer?.nodes) && activeVer.nodes.length > 0
        ? activeVer.nodes
        : Array.isArray(candidate.nodes)
          ? candidate.nodes
          : [];

    const normalizedNodes: N8nNode[] = rawNodes.filter(isObjectRecord).map((n, idx) => {
      const pos = Array.isArray(n.position) ? n.position : [];
      const px = typeof pos[0] === 'number' && Number.isFinite(pos[0]) ? pos[0] : idx * 240;
      const py = typeof pos[1] === 'number' && Number.isFinite(pos[1]) ? pos[1] : 160;
      const nodeName = typeof n.name === 'string' && n.name ? n.name : String(n.id || `Node ${idx + 1}`);
      return {
        id: typeof n.id === 'string' && n.id ? n.id : `${nodeName}-${idx}`,
        name: nodeName,
        type: typeof n.type === 'string' ? n.type : 'unknown',
        typeVersion: typeof n.typeVersion === 'number' ? n.typeVersion : undefined,
        position: [px, py],
        parameters: isObjectRecord(n.parameters) ? n.parameters : undefined,
      };
    });

    const activeConns = isObjectRecord(activeVer?.connections) ? (activeVer.connections as ConnectionsMap) : null;
    const candidateConns = isObjectRecord(candidate.connections) ? (candidate.connections as ConnectionsMap) : null;
    const rootConns = isObjectRecord(raw.connections) ? (raw.connections as ConnectionsMap) : null;
    const resolvedConnections =
      (activeConns && Object.keys(activeConns).length > 0 ? activeConns : null) ||
      (candidateConns && Object.keys(candidateConns).length > 0 ? candidateConns : null) ||
      rootConns ||
      {};

    return {
      nodes: normalizedNodes,
      connections: resolvedConnections,
    };
  }, [workflow]);

  const { nodes, connections } = wfData;

  // Build edges across main and auxiliary/AI connection types
  const { edges, inputPortCounts } = useMemo(() => {
    const result: Edge[] = [];
    const maxInputByNode = new Map<string, number>();
    if (!connections) return { edges: result, inputPortCounts: maxInputByNode };

    for (const [fromKey, connByType] of Object.entries(connections)) {
      if (!isObjectRecord(connByType)) continue;
      for (const [connType, rawBranches] of Object.entries(connByType)) {
        if (!Array.isArray(rawBranches)) continue;
        const normalizedBranches: Array<Array<N8nConnection | null>> = rawBranches.map((entry) => {
          if (Array.isArray(entry)) return entry;
          return entry ? [entry] : [];
        });
        const outputTotal = normalizedBranches.length;

        normalizedBranches.forEach((targets, outputIdx) => {
          targets.forEach((target) => {
            if (!target || typeof target.node !== 'string' || !target.node) return;
            const inIdx = typeof target.index === 'number' && target.index >= 0 ? target.index : 0;
            if (connType === 'main') {
              const prevMax = maxInputByNode.get(target.node) ?? 0;
              if (inIdx + 1 > prevMax) {
                maxInputByNode.set(target.node, inIdx + 1);
              }
            }
            result.push({
              from: fromKey,
              to: target.node,
              connectionType: target.type || connType,
              fromOutputIndex: outputIdx,
              fromOutputTotal: outputTotal,
              toInputIndex: inIdx,
            });
          });
        });
      }
    }

    return { edges: result, inputPortCounts: maxInputByNode };
  }, [connections]);

  // Node lookup by name with fallback to id
  const resolveNode = useMemo(() => {
    const byName = new Map<string, N8nNode>();
    const byId = new Map<string, N8nNode>();
    nodes.forEach((n) => {
      byName.set(n.name, n);
      byId.set(n.id, n);
    });
    return (key: string): N8nNode | undefined => byName.get(key) ?? byId.get(key);
  }, [nodes]);

  // Explicit positive SVG coordinate bounds so the SVG viewport never collapses to 0x0
  const canvasBounds = useMemo(() => {
    if (!nodes.length) {
      return { minX: 0, minY: 0, width: 800, height: 400 };
    }
    const xs = nodes.map((n) => n.position[0]);
    const ys = nodes.map((n) => n.position[1]);
    const minX = Math.min(...xs) - CANVAS_PAD;
    const minY = Math.min(...ys) - CANVAS_PAD;
    const maxX = Math.max(...xs) + NODE_W + CANVAS_PAD;
    const maxY = Math.max(...ys) + NODE_H + CANVAS_PAD;
    return {
      minX,
      minY,
      width: Math.max(400, maxX - minX),
      height: Math.max(300, maxY - minY),
    };
  }, [nodes]);

  const fitToView = useCallback(() => {
    if (!nodes.length || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xs = nodes.map((n) => n.position[0]);
    const ys = nodes.map((n) => n.position[1]);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs) + NODE_W;
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys) + NODE_H;
    const contentW = maxX - minX + 80;
    const contentH = maxY - minY + 80;
    const s = Math.min(rect.width / contentW, rect.height / contentH, 1.5);
    const clampedScale = Math.max(SCALE_MIN, Math.min(s, SCALE_MAX));
    setScale(clampedScale);
    setOffset({
      x: (rect.width - contentW * clampedScale) / 2 - minX * clampedScale + 40 * clampedScale,
      y: (rect.height - contentH * clampedScale) / 2 - minY * clampedScale + 40 * clampedScale,
    });
  }, [nodes]);

  useEffect(() => {
    fitToView();
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let fittedNonZero = el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (box && box.width > 0 && box.height > 0 && !fittedNonZero) {
        fittedNonZero = true;
        fitToView();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitToView]);

  // Zoom
  const zoom = useCallback((delta: number) => {
    setScale((prev) => Math.max(SCALE_MIN, Math.min(prev + delta, SCALE_MAX)));
  }, []);

  // Mouse wheel zoom
  const handleWheel = useCallback(
    (e: React.WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY > 0 ? -SCALE_STEP : SCALE_STEP;
      zoom(delta);
    },
    [zoom],
  );

  // Pan handlers
  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (e.button !== 0) return;
      setDragging(true);
      dragStart.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
    },
    [offset],
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (!dragging) return;
      setOffset({
        x: dragStart.current.ox + (e.clientX - dragStart.current.x),
        y: dragStart.current.oy + (e.clientY - dragStart.current.y),
      });
    },
    [dragging],
  );

  const handleMouseUp = useCallback(() => setDragging(false), []);

  if (!nodes.length) {
    return <div style={{ padding: 24, color: '#999' }}>{t('No nodes found')}</div>;
  }

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', minHeight: 400 }}>
      {/* Toolbar */}
      <div
        style={{
          position: 'absolute',
          top: 8,
          right: 8,
          zIndex: 10,
          display: 'flex',
          gap: 4,
          background: '#fff',
          borderRadius: 6,
          boxShadow: '0 1px 4px rgba(0,0,0,0.12)',
          padding: '4px 6px',
        }}
      >
        <Tooltip title={t('Zoom In')}>
          <ZoomInOutlined style={{ fontSize: 18, cursor: 'pointer', padding: 4 }} onClick={() => zoom(SCALE_STEP)} />
        </Tooltip>
        <Tooltip title={t('Zoom Out')}>
          <ZoomOutOutlined style={{ fontSize: 18, cursor: 'pointer', padding: 4 }} onClick={() => zoom(-SCALE_STEP)} />
        </Tooltip>
        <Tooltip title={t('Fit to View')}>
          <ExpandOutlined style={{ fontSize: 18, cursor: 'pointer', padding: 4 }} onClick={fitToView} />
        </Tooltip>
        <span style={{ fontSize: 11, color: '#999', lineHeight: '26px', marginLeft: 4 }}>
          {Math.round(scale * 100)}%
        </span>
      </div>

      {/* Canvas */}
      <div
        ref={containerRef}
        style={{
          width: '100%',
          height: '100%',
          minHeight: 400,
          overflow: 'hidden',
          cursor: dragging ? 'grabbing' : 'grab',
          background: '#fafafa',
          backgroundImage: 'radial-gradient(circle, #ddd 1px, transparent 1px)',
          backgroundSize: `${20 * scale}px ${20 * scale}px`,
          backgroundPosition: `${offset.x}px ${offset.y}px`,
          borderRadius: 8,
        }}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
      >
        <div
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
            transformOrigin: '0 0',
            position: 'relative',
            width: canvasBounds.width,
            height: canvasBounds.height,
          }}
        >
          {/* SVG Edges with explicit non-zero dimensions and matching user-space viewBox */}
          <svg
            data-testid="n8n-workflow-canvas-edges"
            width={canvasBounds.width}
            height={canvasBounds.height}
            viewBox={`${canvasBounds.minX} ${canvasBounds.minY} ${canvasBounds.width} ${canvasBounds.height}`}
            style={{
              position: 'absolute',
              left: canvasBounds.minX,
              top: canvasBounds.minY,
              width: canvasBounds.width,
              height: canvasBounds.height,
              overflow: 'visible',
              pointerEvents: 'none',
              zIndex: 1,
            }}
          >
            <defs>
              <marker
                id={mainArrowId}
                markerWidth="8"
                markerHeight="6"
                refX="7"
                refY="3"
                orient="auto"
                markerUnits="strokeWidth"
              >
                <polygon points="0 0, 8 3, 0 6" fill="#8c8c8c" />
              </marker>
              <marker
                id={auxArrowId}
                markerWidth="8"
                markerHeight="6"
                refX="7"
                refY="3"
                orient="auto"
                markerUnits="strokeWidth"
              >
                <polygon points="0 0, 8 3, 0 6" fill="#722ed1" />
              </marker>
            </defs>
            {edges.map((edge, i) => {
              const fromNode = resolveNode(edge.from);
              const toNode = resolveNode(edge.to);
              if (!fromNode || !toNode) return null;

              const isAux = edge.connectionType !== 'main';
              const isVerticalAux = isAux && fromNode.position[1] > toNode.position[1] + NODE_H * 0.75;

              const x1 = isVerticalAux ? fromNode.position[0] + NODE_W / 2 : fromNode.position[0] + NODE_W;
              const y1 = isVerticalAux
                ? fromNode.position[1]
                : portOffsetY(fromNode.position[1], edge.fromOutputIndex, edge.fromOutputTotal);

              const targetInputTotal = inputPortCounts.get(toNode.name) ?? inputPortCounts.get(toNode.id) ?? 1;
              const x2 = isVerticalAux ? toNode.position[0] + NODE_W / 2 : toNode.position[0];
              const y2 = isVerticalAux
                ? toNode.position[1] + NODE_H
                : portOffsetY(toNode.position[1], edge.toInputIndex, targetInputTotal);

              const d = isVerticalAux ? verticalEdgePath(x1, y1, x2, y2) : horizontalEdgePath(x1, y1, x2, y2);
              const strokeColor = isAux ? '#722ed1' : '#8c8c8c';

              return (
                <g
                  key={`${edge.from}-${edge.to}-${edge.connectionType}-${edge.fromOutputIndex}-${edge.toInputIndex}-${i}`}
                >
                  <path
                    d={d}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={2}
                    strokeDasharray={isAux ? '5,4' : undefined}
                    markerEnd={`url(#${isAux ? auxArrowId : mainArrowId})`}
                  />
                  <circle cx={x1} cy={y1} r={3} fill="#fff" stroke={strokeColor} strokeWidth={1.75} />
                </g>
              );
            })}
          </svg>

          {/* Nodes */}
          {nodes.map((node) => {
            const meta = getNodeMeta(node.type);
            return (
              <Tooltip
                key={node.id}
                title={
                  <div>
                    <div style={{ fontWeight: 600 }}>{node.name}</div>
                    <div style={{ fontSize: 11, opacity: 0.8 }}>{shortType(node.type)}</div>
                    {node.typeVersion && <div style={{ fontSize: 11, opacity: 0.6 }}>v{node.typeVersion}</div>}
                  </div>
                }
              >
                <div
                  style={{
                    position: 'absolute',
                    left: node.position[0],
                    top: node.position[1],
                    width: NODE_W,
                    height: NODE_H,
                    zIndex: 2,
                    background: meta.bg,
                    border: `2px solid ${meta.color}`,
                    borderRadius: 8,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '0 10px',
                    cursor: 'default',
                    userSelect: 'none',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                    transition: 'box-shadow 0.15s',
                  }}
                  onMouseEnter={(e) => {
                    (e.currentTarget as HTMLDivElement).style.boxShadow = `0 2px 8px ${meta.color}40`;
                  }}
                  onMouseLeave={(e) => {
                    (e.currentTarget as HTMLDivElement).style.boxShadow = '0 1px 3px rgba(0,0,0,0.08)';
                  }}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <span style={{ fontSize: 18, color: meta.color, flexShrink: 0 }}>{meta.icon}</span>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 500,
                      color: '#333',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {node.name}
                  </span>
                </div>
              </Tooltip>
            );
          })}
        </div>
      </div>
    </div>
  );
};
