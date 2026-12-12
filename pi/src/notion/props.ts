/** Helpers to build and read Notion property values. */

/** Notion limits one rich text object to 2000 characters. */
const CHUNK = 2000;
/** And a rich text array to 100 objects. */
const MAX_OBJECTS = 100;

/** Split text into rich text objects of at most 2000 characters, without cutting a character in half. */
export function richText(text: string): Array<{ type: 'text'; text: { content: string } }> {
  const chars = Array.from(text);
  const out: Array<{ type: 'text'; text: { content: string } }> = [];
  for (let i = 0; i < chars.length && out.length < MAX_OBJECTS; i += CHUNK) {
    out.push({ type: 'text', text: { content: chars.slice(i, i + CHUNK).join('') } });
  }
  return out;
}

/** What richText() stores for `text`: anything past 200,000 characters is cut off. */
export function storedText(text: string): string {
  return Array.from(text).slice(0, CHUNK * MAX_OBJECTS).join('');
}

export interface PageProperty {
  type: string;
  title?: Array<{ plain_text: string }>;
  rich_text?: Array<{ plain_text: string }>;
  number?: number | null;
  select?: { name: string } | null;
  checkbox?: boolean;
  relation?: Array<{ id: string }>;
  files?: Array<{ type: string; external?: { url: string } }>;
  formula?: { string?: string | null };
}

export interface Page {
  id: string;
  parent?: { type?: string; data_source_id?: string };
  properties: Record<string, PageProperty | undefined>;
}

export function readText(p: PageProperty | undefined): string {
  const parts = p?.title ?? p?.rich_text ?? [];
  return parts.map((t) => t.plain_text).join('');
}

export function readNumber(p: PageProperty | undefined): number | undefined {
  return p?.number ?? undefined;
}

export function readSelect(p: PageProperty | undefined): string | undefined {
  return p?.select?.name;
}

export function readCheckbox(p: PageProperty | undefined): boolean {
  return p?.checkbox === true;
}

export function readRelationIds(p: PageProperty | undefined): string[] {
  return (p?.relation ?? []).map((r) => r.id);
}

export function readExternalFileUrl(p: PageProperty | undefined): string | undefined {
  return p?.files?.find((f) => f.type === 'external')?.external?.url;
}
