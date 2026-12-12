import type { NotionClient } from './notion/client.js';
import { archiveMissing } from './notion/archive.js';
import { type SyncTargets, syncToNotion } from './notion/sync.js';
import { type KindleSnapshot, type NotionWriter, ImportFailure } from './importer.js';

/** Connects the importer to Notion: write books and highlights, then mark the ones Kindle dropped. */
export function createNotionWriter(client: NotionClient, targets: () => SyncTargets): NotionWriter {
  return {
    async write(snapshot: KindleSnapshot, signal: AbortSignal) {
      const t = targets();
      if (!t.booksDataSourceId || !t.highlightsDataSourceId) {
        throw new ImportFailure('The Notion databases are not set yet. Choose them in the settings.');
      }
      signal.throwIfAborted();
      const synced = await syncToNotion(client, t, snapshot.books, snapshot.highlights, signal);
      signal.throwIfAborted();
      const archived = await archiveMissing(client, t, snapshot.fullyRead, {}, signal);
      if (synced.skipped.length > 0 || archived.suspicious.length > 0) {
        // Not an error, but worth a trace in the service log. The importer only keeps counts.
        console.warn(`marginalia: ${synced.skipped.length} skipped, ${archived.suspicious.length} books not archived (suspicious)`);
      }
      return {
        added: synced.booksAdded + synced.highlightsAdded,
        updated: synced.booksUpdated + synced.highlightsUpdated,
        archived: archived.archived,
      };
    },
  };
}
