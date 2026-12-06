// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceConfigTab } from '../ServiceConfigTab';

const mockRequest = vi.fn();
const mockFlowContext = {
  api: {
    request: (...args: unknown[]) => mockRequest(...args),
  },
};

vi.mock('../../locale', () => ({ useT: () => (key: string) => key }));
vi.mock('@nocobase/flow-engine', () => ({
  useFlowContext: () => mockFlowContext,
}));

async function findSelectOption(text: string): Promise<HTMLElement> {
  let matched: HTMLElement | undefined;
  await waitFor(() => {
    const items = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-item-option-content'));
    matched = items.find((el) => el.textContent === text);
    expect(matched).toBeTruthy();
  });
  return matched as HTMLElement;
}

describe('ServiceConfigTab Vision / OCR model selection', () => {
  beforeEach(() => {
    mockRequest.mockReset();
    if (!window.matchMedia) {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: vi.fn().mockImplementation((query: string) => ({
          matches: false,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        })),
      });
    }
  });

  it('loads Vision / OCR Model options dynamically from selected Vision / OCR LLM Service and resets on service change', async () => {
    mockRequest.mockImplementation(async (req: { url: string; method?: string; data?: Record<string, unknown> }) => {
      if (req.url === 'docUnderstanding:getConfig') {
        return {
          data: {
            data: {
              baseUrl: 'http://localhost:8000',
              authType: 'none',
              engineMode: 'builtin',
              publicGatewayEnabled: true,
              llmService: null,
              llmModel: null,
              visionLlmService: null,
              visionLlmModel: null,
            },
          },
        };
      }
      if (req.url === 'docUnderstanding:listLlmServices') {
        return {
          data: {
            data: [
              {
                llmService: 'svc-openai',
                llmServiceTitle: 'OpenAI Main',
                provider: 'openai',
                enabledModels: [
                  { label: 'gpt-4o', value: 'gpt-4o' },
                  { label: 'gpt-4o-mini', value: 'gpt-4o-mini' },
                ],
              },
              {
                llmService: 'svc-gemini',
                llmServiceTitle: 'Gemini Vision',
                provider: 'google',
                enabledModels: [
                  { label: 'gemini-2.5-flash', value: 'gemini-2.5-flash' },
                  { label: 'gemini-2.5-pro', value: 'gemini-2.5-pro' },
                ],
              },
            ],
          },
        };
      }
      return { data: { data: {} } };
    });

    render(<ServiceConfigTab />);

    // Initially neither service is selected, so Vision / OCR Model renders a text input
    const initialInput = await screen.findByPlaceholderText('gemini-2.5-flash / gpt-4o');
    expect(initialInput.tagName).toBe('INPUT');

    // Open Vision / OCR LLM Service (Optional) select and pick Gemini Vision
    const visionServiceCombobox = screen.getByRole('combobox', { name: 'Vision / OCR LLM Service (Optional)' });
    fireEvent.mouseDown(visionServiceCombobox);
    fireEvent.click(await findSelectOption('Gemini Vision (google)'));

    // Vision / OCR Model (Optional) switches to a Select populated with Gemini models
    await waitFor(() => {
      expect(screen.queryByPlaceholderText('gemini-2.5-flash / gpt-4o')).toBeNull();
    });
    const visionModelCombobox = screen.getByRole('combobox', { name: 'Vision / OCR Model (Optional)' });
    fireEvent.mouseDown(visionModelCombobox);

    const flashOption = await findSelectOption('gemini-2.5-flash');
    expect(await findSelectOption('gemini-2.5-pro')).toBeTruthy();
    fireEvent.click(flashOption);

    // Save configuration and verify payload contains selected service & model
    fireEvent.click(screen.getByRole('button', { name: /Save Configuration/ }));
    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'docUnderstanding:updateConfig',
          method: 'POST',
          data: expect.objectContaining({
            visionLlmService: 'svc-gemini',
            visionLlmModel: 'gemini-2.5-flash',
          }),
        }),
      );
    });

    // Switch Vision / OCR LLM Service to OpenAI Main -> incompatible gemini-2.5-flash resets to null on save
    fireEvent.mouseDown(visionServiceCombobox);
    fireEvent.click(await findSelectOption('OpenAI Main (openai)'));

    const updatedVisionModelCombobox = screen.getByRole('combobox', { name: 'Vision / OCR Model (Optional)' });
    fireEvent.mouseDown(updatedVisionModelCombobox);
    expect(await findSelectOption('gpt-4o')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Save Configuration/ }));
    await waitFor(() => {
      expect(mockRequest).toHaveBeenLastCalledWith(
        expect.objectContaining({
          url: 'docUnderstanding:updateConfig',
          method: 'POST',
          data: expect.objectContaining({
            visionLlmService: 'svc-openai',
            visionLlmModel: null,
          }),
        }),
      );
    });
  });

  it('inherits enabled models from Reasoning LLM Service when Vision / OCR LLM Service is left blank', async () => {
    mockRequest.mockImplementation(async (req: { url: string }) => {
      if (req.url === 'docUnderstanding:getConfig') {
        return {
          data: {
            data: {
              baseUrl: 'http://localhost:8000',
              authType: 'none',
              engineMode: 'builtin',
              publicGatewayEnabled: true,
              llmService: 'svc-openai',
              llmModel: 'gpt-4o',
              visionLlmService: null,
              visionLlmModel: null,
            },
          },
        };
      }
      if (req.url === 'docUnderstanding:listLlmServices') {
        return {
          data: {
            data: [
              {
                llmService: 'svc-openai',
                llmServiceTitle: 'OpenAI Main',
                provider: 'openai',
                enabledModels: [
                  { label: 'gpt-4o', value: 'gpt-4o' },
                  { label: 'gpt-4o-mini', value: 'gpt-4o-mini' },
                ],
              },
            ],
          },
        };
      }
      return { data: { data: {} } };
    });

    render(<ServiceConfigTab />);

    const visionModelCombobox = await screen.findByRole('combobox', { name: 'Vision / OCR Model (Optional)' });
    fireEvent.mouseDown(visionModelCombobox);
    expect(await findSelectOption('gpt-4o-mini')).toBeTruthy();
  });

  it('displays NocoBase Workflow Queue status card and triggers setupWorkflowQueue action', async () => {
    mockRequest.mockImplementation(async (req: { url: string; method?: string }) => {
      if (req.url === 'docUnderstanding:getConfig') {
        return { data: { data: { baseUrl: 'http://localhost:8000', authType: 'none', engineMode: 'builtin' } } };
      }
      if (req.url === 'docUnderstanding:getWorkflowQueueStatus') {
        return {
          data: {
            data: {
              available: true,
              pluginEnabled: true,
              operationWorkflow: { id: 101, key: 'workflow-du-operation-managed', enabled: true, safe: true },
              pipelineWorkflow: { id: 102, key: 'workflow-du-pipeline-managed', enabled: true, safe: true },
            },
          },
        };
      }
      if (req.url === 'docUnderstanding:setupWorkflowQueue') {
        return {
          data: {
            data: {
              available: true,
              pluginEnabled: true,
              operationWorkflow: { id: 103, key: 'workflow-du-operation-managed', enabled: true, safe: true },
              pipelineWorkflow: { id: 104, key: 'workflow-du-pipeline-managed', enabled: true, safe: true },
            },
          },
        };
      }
      return { data: { data: [] } };
    });

    render(<ServiceConfigTab />);

    expect(await screen.findByText('NocoBase Workflow Queue (Default Orchestrator)')).toBeTruthy();
    expect(screen.getByText('Operation Queue: #101')).toBeTruthy();
    expect(screen.getByText('Pipeline Queue: #102')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Provision \/ Repair Managed Workflows/ }));
    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith({
        url: 'docUnderstanding:setupWorkflowQueue',
        method: 'POST',
      });
    });
    expect(await screen.findByText('Operation Queue: #103')).toBeTruthy();
  });

  it('renders per-type workflow limits and submits updated maxConcurrency and maxWorkflows', async () => {
    mockRequest.mockImplementation(async (req: { url: string; method?: string }) => {
      if (req.url === 'docUnderstanding:getConfig') {
        return {
          data: {
            data: {
              baseUrl: 'http://localhost:8000',
              authType: 'none',
              engineMode: 'builtin',
              workflowTypeLimits: {
                extract: { maxConcurrency: 2, maxWorkflows: 4 },
              },
            },
          },
        };
      }
      return { data: { data: {} } };
    });

    render(<ServiceConfigTab />);

    const extractConcurrency = (await screen.findByLabelText('Max Concurrency (extract)')) as HTMLInputElement;
    const extractMaxWfs = screen.getByLabelText('Max Workflows (extract)') as HTMLInputElement;
    expect(extractConcurrency.value).toBe('2');
    expect(extractMaxWfs.value).toBe('4');

    fireEvent.change(extractConcurrency, { target: { value: '6' } });
    fireEvent.blur(extractConcurrency);
    fireEvent.click(screen.getByRole('button', { name: /Save Configuration/ }));

    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'docUnderstanding:updateConfig',
          method: 'POST',
          data: expect.objectContaining({
            workflowTypeLimits: expect.objectContaining({
              extract: { maxConcurrency: 6, maxWorkflows: 4 },
            }),
          }),
        }),
      );
    });
  });

  it('configures LLM document delivery mode (split_pages vs full_file) and external OCR endpoint delegation', async () => {
    mockRequest.mockImplementation(async (req: { url: string; method?: string }) => {
      if (req.url === 'docUnderstanding:getConfig') {
        return {
          data: {
            data: {
              baseUrl: 'http://localhost:8000',
              authType: 'none',
              engineMode: 'builtin',
              llmDocumentDeliveryMode: 'split_pages',
              llmPagesPerBatch: 4,
              ocrEndpointId: null,
              registeredOcrProvider: 'plugin-ocr-custom',
            },
          },
        };
      }
      if (req.url === 'docUnderstanding:listEndpoints') {
        return {
          data: {
            data: [
              {
                id: 77,
                name: 'custom-tesseract-service',
                method: 'POST',
                subpath: '/api/ocr:recognize',
                protocolMode: 'legacy_rest',
                enabled: true,
              },
              {
                id: 1,
                name: 'du-core-ingest',
                method: 'POST',
                subpath: '/api/du/v1/businesses/document-core/actions/ingest',
                protocolMode: 'builtin_du',
                enabled: true,
              },
            ],
          },
        };
      }
      return { data: { data: {} } };
    });

    render(<ServiceConfigTab />);

    // Displays registered OCR plugin badge and split-pages batch input
    expect(await screen.findByText('Registered OCR Plugin: plugin-ocr-custom')).toBeTruthy();
    const batchInput = screen.getByLabelText('Pages per Batch (Split Mode)') as HTMLInputElement;
    expect(batchInput.value).toBe('4');

    // Select external OCR endpoint
    const ocrEndpointSelect = screen.getByRole('combobox', { name: 'External OCR Endpoint (Optional)' });
    fireEvent.mouseDown(ocrEndpointSelect);
    fireEvent.click(await findSelectOption('custom-tesseract-service (POST /api/ocr:recognize)'));

    // Switch to full_file delivery mode -> Pages per Batch input hides cleanly
    const fullFileRadio = screen.getByLabelText('Forward whole file directly to LLM provider');
    fireEvent.click(fullFileRadio);
    await waitFor(() => {
      expect(screen.queryByLabelText('Pages per Batch (Split Mode)')).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: /Save Configuration/ }));
    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'docUnderstanding:updateConfig',
          method: 'POST',
          data: expect.objectContaining({
            llmDocumentDeliveryMode: 'full_file',
            ocrEndpointId: 77,
          }),
        }),
      );
    });
  });
});
