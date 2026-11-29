// SPDX-License-Identifier: Apache-2.0

import axios, { AxiosInstance, AxiosResponse } from 'axios';
import FormData from 'form-data';
import { ServiceConfig, EndpointDef } from '../types';

export interface FileInput {
  fieldName: string;
  buffer: Buffer;
  filename: string;
  mimeType: string;
}

export interface ApiCallOptions {
  endpoint: EndpointDef;
  body?: Record<string, unknown>;
  files?: FileInput[];
  overrideHeaders?: Record<string, string>;
  signal?: AbortSignal;
}

export class ExternalApiClient {
  private config: ServiceConfig;
  private client: AxiosInstance;
  private static readonly HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

  constructor(config: ServiceConfig) {
    this.config = config;
    this.client = axios.create({
      baseURL: config.baseUrl,
      timeout: config.defaultTimeout,
    });
  }

  private buildAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (!this.config.authType || this.config.authType === 'none') {
      return headers;
    }

    if (this.config.authType === 'bearer' && this.config.authKey) {
      headers['Authorization'] = `Bearer ${this.config.authKey}`;
    } else if (this.config.authType === 'api_key' && this.config.authKey) {
      const name = this.config.authHeaderName || 'x-api-key';
      headers[name] = this.config.authKey;
    } else if (this.config.authType === 'custom_header' && this.config.authHeaderName && this.config.authKey) {
      headers[this.config.authHeaderName] = this.config.authKey;
    }

    return headers;
  }

  private sanitizeHeaders(headers?: Record<string, unknown>): Record<string, string> {
    const normalized: Record<string, string> = {};
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
      return normalized;
    }

    for (const [rawName, rawValue] of Object.entries(headers)) {
      const name = rawName.trim();
      if (!name) continue;
      if (!ExternalApiClient.HEADER_NAME_RE.test(name)) {
        throw new Error(`Invalid HTTP header name: ${rawName}`);
      }
      if (rawValue === undefined || rawValue === null) continue;
      normalized[name] = String(rawValue);
    }
    return normalized;
  }

  private withDiscriminator(
    endpoint: EndpointDef,
    body?: Record<string, unknown>,
  ): Record<string, unknown> | undefined {
    const field = endpoint.discriminatorField?.trim();
    if (!field || !endpoint.discriminatorValue) {
      return body;
    }
    const merged: Record<string, unknown> = { ...(body || {}) };
    if (merged[field] !== undefined && merged[field] !== endpoint.discriminatorValue) {
      throw new Error(
        `Discriminator field '${field}' is locked by endpoint configuration (expected '${
          endpoint.discriminatorValue
        }', got '${String(merged[field])}').`,
      );
    }
    merged[field] = endpoint.discriminatorValue;
    return merged;
  }

  private syncQueryParams(endpoint: EndpointDef): Record<string, string> {
    const param = endpoint.syncQueryParam?.trim();
    if (!param) return {};
    return { [param]: 'true' };
  }

  async call(options: ApiCallOptions): Promise<{ status: number; data: unknown; headers: Record<string, unknown> }> {
    const { endpoint, body, files, overrideHeaders, signal } = options;

    const url = endpoint.subpath;
    const method = endpoint.method.toLowerCase();

    let requestData: unknown = body;
    let headers: Record<string, string> = {
      ...this.sanitizeHeaders(this.buildAuthHeaders()),
      ...this.sanitizeHeaders(endpoint.customHeaders),
      ...this.sanitizeHeaders(overrideHeaders),
    };

    if (endpoint.fileInputMode === 'multipart' && files && files.length > 0) {
      const formData = new FormData();
      const bodyWithDiscriminator = this.withDiscriminator(endpoint, body);
      if (bodyWithDiscriminator) {
        for (const [key, value] of Object.entries(bodyWithDiscriminator)) {
          formData.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
        }
      }
      for (const file of files) {
        formData.append(file.fieldName, file.buffer, {
          filename: file.filename,
          contentType: file.mimeType,
        });
      }
      requestData = formData;
      headers = { ...headers, ...formData.getHeaders() };
    } else if (endpoint.fileInputMode === 'base64' && files && files.length > 0) {
      const base64Files: Record<string, { data: string; filename: string; mimeType: string }> = {};
      for (const f of files) {
        base64Files[f.fieldName] = {
          data: f.buffer.toString('base64'),
          filename: f.filename,
          mimeType: f.mimeType,
        };
      }
      requestData = { ...this.withDiscriminator(endpoint, body), _files: base64Files };
      headers['Content-Type'] = 'application/json';
    } else {
      requestData = this.withDiscriminator(endpoint, body);
      headers['Content-Type'] = 'application/json';
    }

    try {
      const isBodyless = ['get', 'delete'].includes(method);
      const response: AxiosResponse<unknown> = await this.client.request({
        url,
        method,
        data: isBodyless ? undefined : requestData,
        params: isBodyless
          ? { ...((requestData as Record<string, unknown>) || {}), ...this.syncQueryParams(endpoint) }
          : this.syncQueryParams(endpoint),
        headers,
        signal,
      });

      return {
        status: response.status,
        data: response.data,
        headers: (response.headers || {}) as Record<string, unknown>,
      };
    } catch (error: unknown) {
      const axiosErr = error as { response?: { status: number; data?: unknown } };
      if (axiosErr?.response) {
        throw new Error(`API Error [${axiosErr.response.status}]: ${JSON.stringify(axiosErr.response.data)}`);
      }
      throw error;
    }
  }

  async get(url: string, overrideHeaders?: Record<string, string>, signal?: AbortSignal): Promise<unknown> {
    const headers = { ...this.buildAuthHeaders(), ...(overrideHeaders || {}) };
    const response = await this.client.get(url, { headers, signal });
    return response.data;
  }
}
