/** How often the Pi imports from Kindle on its own. */
export type ImportFrequency = 'hourly' | 'every6h' | 'daily' | 'off';

/** Settings the web app can read and change. Stored on the Pi. */
export interface Settings {
  importFrequency: ImportFrequency;
  /** Notion data source IDs to write to. Empty until chosen. */
  notion: {
    booksDataSourceId: string;
    highlightsDataSourceId: string;
  };
}
