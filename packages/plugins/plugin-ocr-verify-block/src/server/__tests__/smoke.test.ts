/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createMockServer } from '@nocobase/test';
import PluginOcrVerifyBlockServer from '../plugin';

describe('OCR Verify Block plugin smoke', () => {
  let app;
  let agent;

  beforeEach(async () => {
    app = await createMockServer({
      plugins: ['nocobase', PluginOcrVerifyBlockServer],
      acl: false,
    });
    await app.install();

    const adminUser = await app.db.getRepository('users').findOne();
    agent = app.agent();
    if (adminUser) {
      await agent.login(adminUser);
    }
  });

  afterEach(async () => {
    await app?.destroy();
  });

  it('loads without starting the full app', async () => {
    expect(app).toBeTruthy();
  });

  it('can get settings', async () => {
    const res = await agent.resource('ocrVerifySettings').get();
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('pdfjsVersion');
    expect(res.body.data).toHaveProperty('callbackApiKeySet');
  });

  it('can save settings', async () => {
    const res = await agent.resource('ocrVerifySettings').save({
      values: {
        acceptStatus: 'custom_accepted',
        callbackUrl: 'https://example.com/callback',
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.data.acceptStatus).toBe('custom_accepted');
    expect(res.body.data.callbackUrl).toBe('https://example.com/callback');
  });

  it('can get default mapping', async () => {
    const res = await agent.resource('ocrVerifyMappingProfiles').default();
    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe('default');
    expect(res.body.data.itemsPath).toBe('pages[].items[]');
  });

  it('can perform ocrVerify actions (saveDraft, accept, reject)', async () => {
    const collection = app.db.collection({
      name: 'invoices',
      fields: [
        { name: 'pdf', type: 'json' },
        { name: 'ocrData', type: 'json' },
        { name: 'status', type: 'string' },
      ],
    });
    await collection.sync();

    const record = await collection.repository.create({
      values: {
        pdf: [{ id: 1, url: 'https://example.com/test.pdf' }],
        ocrData: {
          pages: [
            {
              items: [{ id: '1', key: 'invoice_no', value: 'INV-001', confidence: 0.99 }],
            },
          ],
        },
        status: 'pending',
      },
    });

    // 1. Get Payload
    const getPayloadRes = await agent.resource('ocrVerify').getPayload({
      values: {
        collection: 'invoices',
        recordId: record.id,
        pdfField: 'pdf',
        jsonField: 'ocrData',
        statusField: 'status',
      },
    });
    expect(getPayloadRes.status).toBe(200);
    const payload = getPayloadRes.body.data || getPayloadRes.body;
    expect(String(payload.recordId)).toBe(String(record.id));
    expect(payload.pdfUrl).toBe('https://example.com/test.pdf');
    expect(payload.items.length).toBe(1);
    expect(payload.items[0].value).toBe('INV-001');

    // 2. Save Draft
    const saveDraftRes = await agent.resource('ocrVerify').saveDraft({
      values: {
        collection: 'invoices',
        recordId: record.id,
        jsonField: 'ocrData',
        data: {
          pages: [
            {
              items: [{ id: '1', key: 'invoice_no', value: 'INV-001-edited', confidence: 0.99 }],
            },
          ],
        },
      },
    });
    expect(saveDraftRes.status).toBe(200);
    const saveDraftBody = saveDraftRes.body.data || saveDraftRes.body;
    expect(saveDraftBody.ok).toBe(true);
    expect(saveDraftBody.data.pages[0].items[0].value).toBe('INV-001-edited');

    // Verify the record was updated in the DB
    const updatedRecord1 = await collection.repository.findOne({ filterByTk: record.id });
    expect(updatedRecord1.ocrData.pages[0].items[0].value).toBe('INV-001-edited');

    // 3. Accept
    const acceptRes = await agent.resource('ocrVerify').accept({
      values: {
        collection: 'invoices',
        recordId: record.id,
        jsonField: 'ocrData',
        statusField: 'status',
        data: {
          pages: [
            {
              items: [{ id: '1', key: 'invoice_no', value: 'INV-001-final', confidence: 1.0 }],
            },
          ],
        },
      },
    });
    expect(acceptRes.status).toBe(200);
    const acceptBody = acceptRes.body.data || acceptRes.body;
    expect(acceptBody.status).toBe('accepted');

    const updatedRecord2 = await collection.repository.findOne({ filterByTk: record.id });
    expect(updatedRecord2.status).toBe('accepted');
    expect(updatedRecord2.ocrData.pages[0].items[0].value).toBe('INV-001-final');

    // 4. Reject
    const rejectRes = await agent.resource('ocrVerify').reject({
      values: {
        collection: 'invoices',
        recordId: record.id,
        jsonField: 'ocrData',
        statusField: 'status',
      },
    });
    expect(rejectRes.status).toBe(200);
    const rejectBody = rejectRes.body.data || rejectRes.body;
    expect(rejectBody.status).toBe('rejected');

    const updatedRecord3 = await collection.repository.findOne({ filterByTk: record.id });
    expect(updatedRecord3.status).toBe('rejected');
  });

  it('uses category-specific mapping and statuses', async () => {
    const category = await app.db.getRepository('ocrVerifyCategories').create({
      values: {
        name: 'invoice-category',
        title: 'Invoice category',
        itemsPath: 'fields[]',
        idPath: 'code',
        keyPath: 'code',
        valuePath: 'text',
        pagePath: 'box.page',
        rectPath: 'box',
        callbackApiKey: 'secret-category-key',
        acceptStatus: 'category_accepted',
        rejectStatus: 'category_rejected',
        enabled: true,
      },
    });

    const collection = app.db.collection({
      name: 'categoryInvoices',
      fields: [
        { name: 'pdf', type: 'json' },
        { name: 'ocrData', type: 'json' },
        { name: 'status', type: 'string' },
      ],
    });
    await collection.sync();

    const record = await collection.repository.create({
      values: {
        pdf: [{ id: 2, url: 'https://example.com/category.pdf' }],
        ocrData: {
          fields: [
            {
              code: 'total',
              text: '100.00',
              box: { page: 1, x: 10, y: 20, width: 80, height: 24 },
            },
          ],
        },
        status: 'pending',
      },
    });

    const payloadRes = await agent.resource('ocrVerify').getPayload({
      values: {
        collection: 'categoryInvoices',
        recordId: record.id,
        pdfField: 'pdf',
        jsonField: 'ocrData',
        statusField: 'status',
        categoryId: category.id,
      },
    });
    expect(payloadRes.status).toBe(200);
    const payload = payloadRes.body.data || payloadRes.body;
    expect(payload.items[0].key).toBe('total');
    expect(payload.items[0].value).toBe('100.00');
    expect(payload.mapping.valuePath).toBe('text');
    expect(payload.mapping.callbackApiKey).toBeUndefined();
    expect(payload.category.callbackApiKey).toBeUndefined();
    expect(payload.category.callbackApiKeySet).toBe(true);

    const acceptRes = await agent.resource('ocrVerify').accept({
      values: {
        collection: 'categoryInvoices',
        recordId: record.id,
        jsonField: 'ocrData',
        statusField: 'status',
        categoryId: category.id,
        items: [{ key: 'total', value: '101.00' }],
      },
    });
    expect(acceptRes.status).toBe(200);
    const acceptBody = acceptRes.body.data || acceptRes.body;
    expect(acceptBody.status).toBe('category_accepted');
    expect(acceptBody.items[0].value).toBe('101.00');

    const updatedRecord = await collection.repository.findOne({ filterByTk: record.id });
    expect(updatedRecord.status).toBe('category_accepted');
    expect(updatedRecord.ocrData.fields[0].text).toBe('101.00');
  });

  it('grants read-only attachmentOcrResults access to roles with pm.plugin-ocr-verify-block.settings snippet only', () => {
    const adminRole = app.acl.define({ role: 'ocr_settings_admin' });
    adminRole.snippets = new Set(['pm.plugin-ocr-verify-block.settings']);

    const memberRole = app.acl.define({ role: 'ordinary_member' });
    memberRole.snippets = new Set();

    expect(app.acl.can({ role: 'ocr_settings_admin', resource: 'attachmentOcrResults', action: 'list' })).toBeTruthy();
    expect(app.acl.can({ role: 'ocr_settings_admin', resource: 'attachmentOcrResults', action: 'view' })).toBeTruthy();
    expect(app.acl.can({ role: 'ocr_settings_admin', resource: 'attachments', action: 'view' })).toBeTruthy();
    expect(app.acl.can({ role: 'ocr_settings_admin', resource: 'attachmentOcrResults', action: 'destroy' })).toBeNull();
    expect(app.acl.can({ role: 'ordinary_member', resource: 'attachmentOcrResults', action: 'list' })).toBeNull();
  });

  it('routes internal attachment fields through filePreviewAuth:download with image/pdf metadata', async () => {
    const attachment = await app.db.getRepository('attachments').create({
      values: {
        title: 'receipt-scan',
        filename: 'receipt-scan.png',
        extname: '.png',
        mimetype: 'image/png',
        url: '/storage/uploads/receipt-scan.png',
      },
    });

    const collection = app.db.collection({
      name: 'imageInvoices',
      fields: [
        {
          name: 'scanFile',
          type: 'belongsToMany',
          target: 'attachments',
          through: 'image_invoices_scan_files',
        },
        { name: 'ocrData', type: 'json' },
      ],
    });
    await collection.sync();

    const record = await collection.repository.create({
      values: {
        scanFile: [attachment.id],
        ocrData: {
          pages: [{ items: [{ id: '1', key: 'total', value: '550000' }] }],
        },
      },
    });

    const res = await agent.resource('ocrVerify').getPayload({
      values: {
        collection: 'imageInvoices',
        recordId: record.id,
        pdfField: 'scanFile',
        jsonField: 'ocrData',
      },
    });
    expect(res.status).toBe(200);
    const payload = res.body.data || res.body;
    expect(payload.pdfUrl).toBe(
      `/api/filePreviewAuth:download?id=${encodeURIComponent(
        String(attachment.id),
      )}&collection=attachments&mode=inline`,
    );
    expect(String(payload.attachmentId)).toBe(String(attachment.id));
    expect(payload.mimetype).toBe('image/png');
    expect(payload.filename).toBe('receipt-scan.png');
  });

  it('supports reject reason, column write-back on accept, pending queue listing, and callback replay', async () => {
    const collection = app.db.collection({
      name: 'queuedInvoices',
      fields: [
        { name: 'pdf', type: 'json' },
        { name: 'ocrData', type: 'json' },
        { name: 'status', type: 'string' },
        { name: 'invoiceNo', type: 'string' },
        { name: 'totalAmount', type: 'integer' },
      ],
    });
    await collection.sync();

    const r1 = await collection.repository.create({
      values: {
        pdf: [{ url: 'https://example.com/q1.pdf' }],
        ocrData: {
          pages: [
            {
              items: [
                { id: 'invoice_no', key: 'Invoice No', value: 'INV-101' },
                { id: 'total_amount', key: 'Total', value: '18,500,000' },
              ],
            },
          ],
        },
        status: 'pending',
      },
    });
    const r2 = await collection.repository.create({
      values: {
        pdf: [{ url: 'https://example.com/q2.pdf' }],
        ocrData: { pages: [{ items: [{ id: 'invoice_no', key: 'Invoice No', value: 'INV-102' }] }] },
        status: 'pending',
      },
    });

    // 1. Queue lists both pending records and links r1 -> nextRecordId = r2
    const queueRes1 = await agent.resource('ocrVerify').listQueue({
      values: { collection: 'queuedInvoices', statusField: 'status', currentRecordId: r1.id },
    });
    expect(queueRes1.status).toBe(200);
    const q1 = queueRes1.body.data || queueRes1.body;
    expect(q1.total).toBe(2);
    expect(String(q1.nextRecordId)).toBe(String(r2.id));

    // 2. Reject r2 with reason and verify latestReason in getPayload
    const rejectRes = await agent.resource('ocrVerify').reject({
      values: {
        collection: 'queuedInvoices',
        recordId: r2.id,
        pdfField: 'pdf',
        jsonField: 'ocrData',
        statusField: 'status',
        reason: 'Missing seller signature',
      },
    });
    expect(rejectRes.status).toBe(200);
    expect((rejectRes.body.data || rejectRes.body).reason).toBe('Missing seller signature');

    const r2PayloadRes = await agent.resource('ocrVerify').getPayload({
      values: {
        collection: 'queuedInvoices',
        recordId: r2.id,
        pdfField: 'pdf',
        jsonField: 'ocrData',
        statusField: 'status',
      },
    });
    expect((r2PayloadRes.body.data || r2PayloadRes.body).latestReason).toBe('Missing seller signature');

    // 3. Accept r1 with columnMappings write-back (string + comma-formatted integer coercion)
    const acceptRes = await agent.resource('ocrVerify').accept({
      values: {
        collection: 'queuedInvoices',
        recordId: r1.id,
        pdfField: 'pdf',
        jsonField: 'ocrData',
        statusField: 'status',
        columnMappings: {
          invoice_no: 'invoiceNo',
          total_amount: 'totalAmount',
        },
      },
    });
    expect(acceptRes.status).toBe(200);
    const acceptBody = acceptRes.body.data || acceptRes.body;
    expect(acceptBody.mappedColumns).toEqual({
      invoiceNo: 'INV-101',
      totalAmount: 18500000,
    });

    const updatedR1 = await collection.repository.findOne({ filterByTk: r1.id });
    expect(updatedR1.get('invoiceNo')).toBe('INV-101');
    expect(updatedR1.get('totalAmount')).toBe(18500000);
    expect(updatedR1.get('status')).toBe('accepted');

    // 4. Replay callback via ocrVerify:replayCallback
    await agent.resource('ocrVerifySettings').save({
      values: { callbackUrl: 'http://127.0.0.1:1/unreachable-test-hook', callbackTimeoutMs: 1000 },
    });
    const replayRes = await agent.resource('ocrVerify').replayCallback({
      values: { historyId: acceptBody.history.id },
    });
    expect(replayRes.status).toBe(200);
    const replayBody = replayRes.body.data || replayRes.body;
    expect(replayBody.callback.callbackUrl).toBe('http://127.0.0.1:1/unreachable-test-hook');
  });
});
