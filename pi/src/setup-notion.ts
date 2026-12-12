// Usage: node dist/setup-notion.js <books-data-source-id> <highlights-data-source-id>
// Brings the two Notion databases to the shape Marginalia needs, then saves their IDs
// in settings. Safe to run again.
import { readSecret } from './config.js';
import { NotionClient } from './notion/client.js';
import { ensureSchema } from './notion/schema.js';
import { SettingsStore, mergeSettings, DEFAULT_SETTINGS } from './settings.js';

const args = process.argv.slice(2);
if (args.length !== 2) {
  console.error('Usage: setup-notion <books-data-source-id> <highlights-data-source-id>');
  process.exit(2);
}
const [books, highlights] = args as [string, string];

// Validate and normalize the IDs in memory first. Nothing is saved or changed yet.
const wanted = mergeSettings(DEFAULT_SETTINGS, { notion: { booksDataSourceId: books, highlightsDataSourceId: highlights } });
if (wanted.notion.booksDataSourceId === wanted.notion.highlightsDataSourceId) {
  console.error('The books and highlights data sources must be different.');
  process.exit(2);
}

const client = new NotionClient({ token: await readSecret('notion-token') });
const { changed } = await ensureSchema(client, wanted.notion);
console.log(changed.length === 0 ? 'Already up to date.' : changed.map((c) => `- ${c}`).join('\n'));

// Only after the databases are in shape: remember them.
const store = new SettingsStore();
await store.load();
await store.update({ notion: wanted.notion });
