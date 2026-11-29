// SPDX-License-Identifier: Apache-2.0

export const name = 'plugin-workflow-document-understanding';
export const tExpr = (key: string) => `{{t(${JSON.stringify(key)}, { ns: "${name}" })}}`;
