# OCR Verify Block

NocoBase plugin for verifying OCR JSON data against a PDF attachment field.

## MVP scope

- Registers an `OCR Verify` block.
- Loads the PDF from a NocoBase attachment field.
- Loads OCR data from a JSON field.
- Normalizes OCR lines/items through a mapping profile.
- Renders PDF through PDF.js CDN with a CDN web worker.
- Draws an overlay for either rectangle coordinates or 4-point polygons.
- Allows editing OCR values.
- Supports `saveDraft`, `accept`, and `reject` actions.
- Updates the JSON field and an optional string status field.
- Stores verify history.
- Optionally calls a configured callback URL with `X-API-Key`.
- Supports verify categories with per-category mapping, statuses, callback URL, and callback API key.
- Exposes API actions and a Skill Hub-compatible skill template.
- Requires `plugin-file-preview-auth` for authenticated PDF downloads, and `plugin-workflow-file-ocr` for OCR retry/status actions (`workflowFileOcr:runOcr`, `workflowFileOcr:getOcrStatus`) and the `attachmentOcrResults` collection.

## Default OCR JSON shape

```json
{
  "pages": [
    {
      "page": 1,
      "items": [
        {
          "id": "invoice_no",
          "key": "Invoice No",
          "value": "INV-001",
          "confidence": 0.92,
          "position": {
            "page": 1,
            "x": 120,
            "y": 240,
            "width": 180,
            "height": 32,
            "unit": "px"
          },
          "points": [
            { "x": 120, "y": 240 },
            { "x": 300, "y": 240 },
            { "x": 300, "y": 272 },
            { "x": 120, "y": 272 }
          ],
          "status": "pending"
        }
      ]
    }
  ]
}
```

The default mapping profile uses `pages[].items[]`, `key`, `value`, `position`, `points`, `confidence`, and `status`.

## API

- `ocrVerify:getPayload`
- `ocrVerify:saveDraft`
- `ocrVerify:accept`
- `ocrVerify:reject`
- `ocrVerifySettings:get`
- `ocrVerifySettings:save`
- `ocrVerifySettings:testCallback`
- `ocrVerifyMappingProfiles:default`

Requests can pass `categoryId` or `categoryName` to use the selected verify category as the mapping profile and action configuration.

## Next implementation steps

- Replace manual block field inputs with datasource/collection/field pickers.
- Add current-selection queue mode for table/list selections.
- Add callback replay in the history tab.
- Add e2e coverage for PDF rendering and overlay scaling.

## Client v2 workflow review

The **OCR verification** workflow node assigns a PDF and its extracted JSON to one reviewer in **My manual tasks**. Saving a draft keeps the job pending. Accepting makes the corrected JSON available to the next node. Rejecting ends the execution.

[Configuration, sequence diagram and review screen sample (Tiếng Việt)](docs/workflow-review.vi.md)
