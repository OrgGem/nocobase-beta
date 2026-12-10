const fs = require('node:fs/promises');
const path = require('node:path');
const { session } = require('./host-session.cjs');
const journalPath = path.join(__dirname, '../docs/host-fixture.json');
const collection = 'tableRenderOptimizerQA20261209';
async function main() {
  const { api } = await session();
  const journal =
    process.argv[2] === 'resume'
      ? JSON.parse(await fs.readFile(journalPath, 'utf8'))
      : { collection, createdAt: new Date().toISOString() };
  const save = () => fs.writeFile(journalPath, JSON.stringify(journal, null, 2));
  if (process.argv[2] === 'cleanup') {
    const saved = JSON.parse(await fs.readFile(journalPath, 'utf8'));
    for (const uid of [saved.gridUid, saved.pageUid].filter(Boolean))
      await api('flowModels:destroy', { filterByTk: uid }, {});
    if (saved.routeId) await api('desktopRoutes:destroy', { filterByTk: saved.routeId }, {});
    await api('collections:destroy', { filterByTk: saved.collection }, {});
    saved.cleanedAt = new Date().toISOString();
    await fs.writeFile(journalPath, JSON.stringify(saved, null, 2));
    console.log('Fixture cleaned');
    return;
  }
  if (process.argv[2] !== 'resume') {
    try {
      await fs.access(journalPath);
      throw new Error('Fixture journal already exists; inspect it before recreating');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const fields = Array.from({ length: 20 }, (_, i) => ({
    name: `value${i + 1}`,
    type: 'string',
    interface: 'input',
    uiSchema: { title: `QA ${i + 1}`, type: 'string', 'x-component': 'Input' },
  }));
  if (!journal.routeId) {
    await api(
      'collections:create',
      {},
      {
        name: collection,
        title: 'Table render optimizer temporary QA',
        template: 'general',
        autoGenId: true,
        createdAt: true,
        updatedAt: true,
        fields,
      },
    );
    await save();
    for (let offset = 0; offset < 1000; offset += 100) {
      await api(
        `${collection}:create`,
        {},
        Array.from({ length: 100 }, (_, i) =>
          Object.fromEntries(
            fields.map((field, column) => [field.name, `QA-${String(offset + i + 1).padStart(4, '0')}-${column + 1}`]),
          ),
        ),
      );
    }
    const route = await api(
      'desktopRoutes:create',
      {},
      {
        type: 'flowPage',
        title: 'Table optimizer QA (temporary)',
        schemaUid: 'troqa20261209',
        menuSchemaUid: 'troqamenu20261209',
        hideInMenu: true,
        enableTabs: false,
        displayTitle: true,
        children: [{ type: 'tabs', schemaUid: 'troqatab20261209', tabSchemaName: 'troqa', hidden: true }],
      },
    );
    journal.routeId = route.data.id;
    journal.routeUid = route.data.schemaUid;
    await save();
  }
  const routes = await api('desktopRoutes:listAccessible', { paginate: false });
  const tabUid = routes.data.find((route) => route.id === journal.routeId).children[0].schemaUid;
  journal.pageUid = 'troqapage20261209';
  journal.gridUid = 'troqagrid20261209';
  journal.tableUid = 'troqatable20261209';
  await save();
  await api(
    'flowModels:save',
    {},
    {
      uid: journal.pageUid,
      parentId: journal.routeUid,
      subKey: 'page',
      subType: 'object',
      use: 'RootPageModel',
      props: { routeId: journal.routeId, title: 'Table optimizer QA', enableTabs: false, displayTitle: true },
      stepParams: { pageSettings: { general: { title: 'Table optimizer QA', enableTabs: false, displayTitle: true } } },
    },
  );
  const grid = { rows: { row1: [[journal.tableUid]] }, sizes: { row1: [24] }, rowOrder: ['row1'] };
  await api(
    'flowModels:save',
    {},
    {
      uid: journal.gridUid,
      parentId: tabUid,
      subKey: 'grid',
      subType: 'object',
      use: 'BlockGridModel',
      props: grid,
      stepParams: { gridSettings: { grid } },
      subModels: {
        items: [
          {
            uid: journal.tableUid,
            use: 'TableBlockModel',
            stepParams: {
              resourceSettings: { init: { dataSourceKey: 'main', collectionName: collection } },
              tableSettings: {
                pageSize: { pageSize: 100 },
                quickEdit: { editable: true },
                defaultSorting: { sort: [{ field: 'id', direction: 'asc' }] },
              },
            },
            subModels: {
              columns: fields.map((field, index) => {
                const init = { dataSourceKey: 'main', collectionName: collection, fieldPath: field.name };
                return {
                  uid: `troqacol${index}`,
                  use: 'TableColumnModel',
                  stepParams: { fieldSettings: { init } },
                  subModels: {
                    field: {
                      uid: `troqafield${index}`,
                      use: 'DisplayTextFieldModel',
                      stepParams: { fieldSettings: { init } },
                    },
                  },
                };
              }),
              actions: [{ uid: 'troqarefresh', use: 'RefreshActionModel' }],
            },
          },
        ],
      },
    },
  );
  journal.ready = true;
  await save();
  console.log(JSON.stringify(journal));
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
