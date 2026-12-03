// SPDX-License-Identifier: Apache-2.0
import { ServerResponse, IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startCodeModeHeartbeat } from '../services/CodeModeHeartbeat';

afterEach(() => {
  vi.useRealTimers();
});

describe('Code Mode SSE transport', () => {
  it('keeps a silent stream alive without committing unopened responses or emitting invalid JSON', () => {
    vi.useFakeTimers();
    const response = new ServerResponse(new IncomingMessage(new Socket()));
    const write = vi.spyOn(response, 'write').mockReturnValue(true);
    const stop = startCodeModeHeartbeat(response);
    vi.advanceTimersByTime(30000);
    expect(write).not.toHaveBeenCalled();
    response.setHeader('Content-Type', 'text/event-stream');
    response.writeHead(200);
    vi.advanceTimersByTime(150000);
    expect(write).toHaveBeenCalledTimes(10);
    for (const [frame] of write.mock.calls) {
      expect(
        JSON.parse(
          String(frame)
            .replace(/^data: /, '')
            .trim(),
        ),
      ).toEqual({ type: 'orchestrator_heartbeat' });
    }
    stop();
    vi.advanceTimersByTime(30000);
    expect(write).toHaveBeenCalledTimes(10);
    expect(response.listenerCount('close')).toBe(0);
    expect(response.listenerCount('finish')).toBe(0);
  });

  it.each(['close', 'finish'])('stops on %s and leaves non-SSE responses alone', (event) => {
    vi.useFakeTimers();
    const response = new ServerResponse(new IncomingMessage(new Socket()));
    response.setHeader('Content-Type', 'application/json');
    response.writeHead(403);
    const write = vi.spyOn(response, 'write').mockReturnValue(true);
    startCodeModeHeartbeat(response);
    vi.advanceTimersByTime(30000);
    expect(write).not.toHaveBeenCalled();
    response.emit(event);
    expect(vi.getTimerCount()).toBe(0);
    expect(response.listenerCount('close')).toBe(0);
    expect(response.listenerCount('finish')).toBe(0);
  });

  it('does not add data while the consumer applies backpressure', () => {
    vi.useFakeTimers();
    const response = new ServerResponse(new IncomingMessage(new Socket()));
    response.setHeader('Content-Type', 'text/event-stream');
    response.writeHead(200);
    vi.spyOn(response, 'writableNeedDrain', 'get').mockReturnValue(true);
    const write = vi.spyOn(response, 'write').mockReturnValue(false);
    const stop = startCodeModeHeartbeat(response);
    vi.advanceTimersByTime(45000);
    expect(write).not.toHaveBeenCalled();
    stop();
  });
});
