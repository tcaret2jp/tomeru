/** A book as read from Kindle. The ASIN identifies it. */
export interface KindleBook {
  asin: string;
  title: string;
  author?: string;
  /** https URL of the cover image. */
  coverUrl?: string;
}

export type HighlightColor = 'yellow' | 'blue' | 'pink' | 'orange';

/** A highlight as read from Kindle. `id` is Amazon's ID for it. */
export interface KindleHighlight {
  id: string;
  asin: string;
  text: string;
  note?: string;
  location?: number;
  page?: number;
  color?: HighlightColor;
}
