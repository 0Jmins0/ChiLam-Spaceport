import { normalizeUrl } from '#src/dedupe';
import type { FeedMediaType, NormalizedFeedItem, NormalizedFeedMedia } from '#src/types';

export interface ParsedFeed {
  format: 'RSS' | 'ATOM';
  title: string;
  items: NormalizedFeedItem[];
}

const XML_NAME_PREFIX = '(?:[\\w.-]+:)?';
const MAX_MEDIA_PER_ITEM = 20;

function decodeEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    quot: '"',
  };
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|apos|gt|lt|quot);/gi, (match, entity: string) => {
    if (entity[0] !== '#') return named[entity.toLowerCase()] ?? match;
    const hexadecimal = entity[1]?.toLowerCase() === 'x';
    const codePoint = Number.parseInt(entity.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
    if (
      !Number.isSafeInteger(codePoint) ||
      codePoint < 0 ||
      codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      return match;
    }
    return String.fromCodePoint(codePoint);
  });
}

function cleanText(value: string, maxLength: number): string {
  const withoutCdata = value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1');
  const decoded = decodeEntities(withoutCdata);
  const withoutMarkup = decoded
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(withoutMarkup).replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function element(block: string, name: string): string | null {
  const pattern = new RegExp(
    `<${XML_NAME_PREFIX}${name}\\b[^>]*>([\\s\\S]*?)<\\/${XML_NAME_PREFIX}${name}\\s*>`,
    'i',
  );
  return pattern.exec(block)?.[1] ?? null;
}

function elements(block: string, name: string): string[] {
  const pattern = new RegExp(
    `<${XML_NAME_PREFIX}${name}\\b[^>]*>([\\s\\S]*?)<\\/${XML_NAME_PREFIX}${name}\\s*>`,
    'gi',
  );
  return [...block.matchAll(pattern)].map((match) => match[1]);
}

function attribute(value: string, name: string): string | null {
  const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = pattern.exec(value);
  return match ? decodeEntities(match[1] ?? match[2] ?? '') : null;
}

function atomLink(block: string): string | null {
  const pattern = new RegExp(`<${XML_NAME_PREFIX}link\\b([^>]*)\\/?\\s*>`, 'gi');
  let fallback: string | null = null;
  for (const match of block.matchAll(pattern)) {
    const href = attribute(match[1], 'href');
    if (!href) continue;
    const relation = attribute(match[1], 'rel')?.toLowerCase();
    if (!fallback) fallback = href;
    if (!relation || relation === 'alternate') return href;
  }
  return fallback;
}

function normalizedMimeType(value: string | null): string | undefined {
  if (!value) return undefined;
  const mimeType = value.split(';', 1)[0]?.trim().toLowerCase();
  return mimeType && /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mimeType)
    ? mimeType.slice(0, 100)
    : undefined;
}

function mediaType(
  mimeType: string | undefined,
  medium: string | null,
  thumbnail: boolean,
): FeedMediaType | null {
  if (mimeType?.startsWith('image/')) return 'IMAGE';
  if (mimeType?.startsWith('video/')) return 'VIDEO';
  if (mimeType?.startsWith('audio/')) return 'AUDIO';
  if (mimeType) return 'FILE';

  switch (medium?.trim().toLowerCase()) {
    case 'image':
      return 'IMAGE';
    case 'video':
      return 'VIDEO';
    case 'audio':
      return 'AUDIO';
    case 'document':
    case 'file':
      return 'FILE';
    default:
      return thumbnail ? 'IMAGE' : null;
  }
}

function mediaUrl(value: string | null, feedUrl: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim(), feedUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return normalizeUrl(url.toString());
  } catch {
    return null;
  }
}

function feedMedia(block: string, feedUrl: string, atom: boolean): NormalizedFeedMedia[] {
  const candidates: Array<{ index: number; media: NormalizedFeedMedia }> = [];
  const pattern = /<(media:content|media:thumbnail|enclosure|(?:[\w.-]+:)?link)\b([^>]*)>/gi;
  for (const match of block.matchAll(pattern)) {
    const elementName = match[1].toLowerCase();
    const attributes = match[2] ?? '';
    const isAtomEnclosure = atom && elementName.endsWith('link');
    if (isAtomEnclosure && attribute(attributes, 'rel')?.trim().toLowerCase() !== 'enclosure') {
      continue;
    }
    if (!atom && elementName.endsWith('link')) continue;

    const thumbnail = elementName === 'media:thumbnail';
    const rawUrl = isAtomEnclosure ? attribute(attributes, 'href') : attribute(attributes, 'url');
    const url = mediaUrl(rawUrl, feedUrl);
    if (!url) continue;
    const mimeType = normalizedMimeType(attribute(attributes, 'type'));
    const type = mediaType(mimeType, attribute(attributes, 'medium'), thumbnail);
    if (!type) continue;
    candidates.push({
      index: match.index ?? 0,
      media: { url, type, ...(mimeType ? { mimeType } : {}) },
    });
  }

  const output: NormalizedFeedMedia[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates.sort((left, right) => left.index - right.index)) {
    if (seen.has(candidate.media.url)) continue;
    seen.add(candidate.media.url);
    output.push(candidate.media);
    if (output.length >= MAX_MEDIA_PER_ITEM) break;
  }
  return output;
}

function canonicalLink(value: string | null, feedUrl: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(cleanText(value, 4000), feedUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return normalizeUrl(url.toString());
  } catch {
    return null;
  }
}

function timestamp(value: string | null): string | null {
  if (!value) return null;
  const time = Date.parse(cleanText(value, 200));
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function requiredTitle(block: string): string | null {
  const title = cleanText(element(block, 'title') ?? '', 1000);
  return title || null;
}

function parseRssItem(
  block: string,
  context: { sourceKey: string; sourceName: string; feedUrl: string },
): NormalizedFeedItem | null {
  const title = requiredTitle(block);
  if (!title) return null;
  const guid = cleanText(element(block, 'guid') ?? '', 2000) || null;
  const link =
    canonicalLink(element(block, 'link'), context.feedUrl) ?? canonicalLink(guid, context.feedUrl);
  const description = element(block, 'encoded') ?? element(block, 'description') ?? '';
  const externalId = guid || link;
  return {
    externalId,
    title,
    url: link,
    publishedAt: timestamp(element(block, 'pubDate') ?? element(block, 'date')),
    updatedAt: timestamp(element(block, 'updated')),
    summary: cleanText(description, 20_000),
    media: feedMedia(block, context.feedUrl, false),
    ...context,
  };
}

function parseAtomEntry(
  block: string,
  context: { sourceKey: string; sourceName: string; feedUrl: string },
): NormalizedFeedItem | null {
  const title = requiredTitle(block);
  if (!title) return null;
  const link = canonicalLink(atomLink(block), context.feedUrl);
  const summary = element(block, 'summary') ?? element(block, 'content') ?? '';
  const externalId = cleanText(element(block, 'id') ?? '', 2000) || link;
  return {
    externalId,
    title,
    url: link,
    publishedAt: timestamp(element(block, 'published')),
    updatedAt: timestamp(element(block, 'updated')),
    summary: cleanText(summary, 20_000),
    media: feedMedia(block, context.feedUrl, true),
    ...context,
  };
}

export function decodeXmlBody(body: Uint8Array): string {
  const text = Buffer.from(body)
    .toString('utf8')
    .replace(/^\uFEFF/, '');
  const declaration = /^\s*<\?xml\b([^?]*)\?>/i.exec(text)?.[1] ?? '';
  const encoding = attribute(declaration, 'encoding')?.toLowerCase();
  if (encoding && !['utf-8', 'utf8', 'us-ascii', 'ascii'].includes(encoding)) {
    throw new Error(`Unsupported feed encoding without an explicit decoder: ${encoding}`);
  }
  return text;
}

export function parseFeed(
  xml: string,
  context: { sourceKey: string; sourceName: string; feedUrl: string },
): ParsedFeed {
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(xml)) {
    throw new Error('Feeds containing DTD or entity declarations are not supported');
  }
  const isAtom = new RegExp(`<${XML_NAME_PREFIX}feed\\b`, 'i').test(xml);
  const isRss = /<rss\b|<rdf:RDF\b/i.test(xml);
  if (!isAtom && !isRss) throw new Error('Response is not a supported RSS 2.0 or Atom feed');

  const format = isAtom ? 'ATOM' : 'RSS';
  const blocks = elements(xml, isAtom ? 'entry' : 'item');
  const items = blocks
    .map((block) => (isAtom ? parseAtomEntry(block, context) : parseRssItem(block, context)))
    .filter((item): item is NormalizedFeedItem => item !== null);
  const title = cleanText(element(xml, 'title') ?? '', 1000) || context.sourceName;
  return { format, title, items };
}
