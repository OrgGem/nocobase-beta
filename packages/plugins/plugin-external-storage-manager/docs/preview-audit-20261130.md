# Custom plugin preview audit — 2026-11-30

## Fixed: External Storage Manager 1.1.21

Both FileBrowser implementations previously bypassed NocoBase's file preview registry. Any file other than image/audio/video unconditionally displayed Download, including DOCX, XLSX, XLS, PPTX, PDF and text. Confirmed in installed 1.1.20 source and bundles on app1 and app2.

Both clients now resolve the registered file previewer, passing the filename, extension, authenticated extStorage download URL, current file/list, navigation and close callbacks. The file-manager v2 registry is also the registry re-exported by its v1 entry. With plugin-file-preview-auth enabled, its existing renderer performs authenticated blob loading. Audio/video keep their native controls. Missing handlers keep the previous download fallback. No upstream packages or server ACL rules changed.

Regression tests exercise both runtime components, six document formats, metadata/source forwarding, next/close and missing-handler fallback. These are component integration tests, not a live browser rendering test.

## Other findings (not changed in this patch)

| Component | Finding |
| --- | --- |
| Carbone client-v2 TemplatePreviewModal | Same integration gap: local PDF/HTML/text/image allowlist, Office always download-only. Used by TemplatesTab and VersionHistory. Connect to the v2 file preview registry after authenticated blob loading. |
| Carbone TestPlaygroundTab, v1 and v2 | ResultPreview has the same fixed inline allowlist; DOCX/XLSX/PPTX render outputs show an unsupported notice. Connect the generated Blob to an inline registered previewer. |
| Carbone client-v1 TemplatePreviewModal | Already consults attachmentFileTypes and filePreviewTypes; does not have the unconditional Office fallback. |
| AI Chat File Preview | Uses plugin-file-preview-auth.openDocumentPreview for supported persisted file sources; no equivalent bypass found. |
| AI Browser / AI Drawio | Iframes embed applications rather than Office files; not the same problem. |
| File Preview Auth | Local renderers exist for DOCX, XLSX/XLS, PPTX, PDF and text. Legacy DOC/PPT are explicitly unsupported; registering a handler does not add a converter for those formats. |

Audit searched custom plugin source for preview registries/controllers, iframe rendering and unsupported/download-only notices, then traced the relevant callers. This is a source audit, not an exhaustive live test of every plugin and file format.

Deployment: local build/package only; portal still uses 1.1.20 until installed. No production configuration changed by this patch.

Validation: 14 component tests passed; ESLint passed; v1/v2/server build and npm pack passed; archive inspector found all required artifacts. Existing Ant Design deprecation/act warnings appear in the component test output. Browser rendering against portal was not run for this patch.
