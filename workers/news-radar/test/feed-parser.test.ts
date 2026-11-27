import assert from 'node:assert/strict';
import test from 'node:test';

import { parseFeed } from '#src/feed-parser';

const context = {
  sourceKey: 'source-a',
  sourceName: 'Source A',
  feedUrl: 'https://feeds.example.test/news.xml',
};

test('parses RSS 2.0 common fields and namespaced content', () => {
  const feed = parseFeed(
    `<?xml version="1.0" encoding="UTF-8"?>
     <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
       <channel>
         <title>Entertainment Feed</title>
         <item>
           <guid>article-1</guid>
           <title><![CDATA[张智霖 新闻标题]]></title>
           <link>/articles/1?utm_source=rss</link>
           <pubDate>Fri, 27 Nov 2026 08:00:00 GMT</pubDate>
           <content:encoded><![CDATA[<p>正文摘要 &amp; 补充</p>]]></content:encoded>
         </item>
       </channel>
     </rss>`,
    context,
  );

  assert.equal(feed.format, 'RSS');
  assert.equal(feed.title, 'Entertainment Feed');
  assert.equal(feed.items.length, 1);
  assert.equal(feed.items[0].externalId, 'article-1');
  assert.equal(feed.items[0].url, 'https://feeds.example.test/articles/1');
  assert.equal(feed.items[0].publishedAt, '2026-11-27T08:00:00.000Z');
  assert.equal(feed.items[0].summary, '正文摘要 & 补充');
});

test('parses Atom alternate links, timestamps, and escaped summaries', () => {
  const feed = parseFeed(
    `<?xml version="1.0"?>
     <feed xmlns="http://www.w3.org/2005/Atom">
       <title>Atom Feed</title>
       <entry>
         <id>tag:example.test,2026:2</id>
         <title>Interview Update</title>
         <link rel="self" href="https://feeds.example.test/entry/2.atom" />
         <link rel="alternate" href="https://example.test/interview/2?utm_medium=feed" />
         <published>2026-11-27T10:30:00+08:00</published>
         <updated>2026-11-27T11:00:00+08:00</updated>
         <summary type="html">&lt;p&gt;Exclusive interview summary&lt;/p&gt;</summary>
       </entry>
     </feed>`,
    context,
  );

  assert.equal(feed.format, 'ATOM');
  assert.equal(feed.items[0].url, 'https://example.test/interview/2');
  assert.equal(feed.items[0].publishedAt, '2026-11-27T02:30:00.000Z');
  assert.equal(feed.items[0].updatedAt, '2026-11-27T03:00:00.000Z');
  assert.equal(feed.items[0].summary, 'Exclusive interview summary');
});

test('rejects XML entity declarations', () => {
  assert.throws(
    () =>
      parseFeed(
        '<!DOCTYPE rss [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><rss><channel /></rss>',
        context,
      ),
    /DTD or entity/,
  );
});
