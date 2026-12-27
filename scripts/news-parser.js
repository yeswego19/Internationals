const Parser = require('rss-parser');
const fs = require('fs');
const fetch = require('node-fetch');

const GROQ_KEY = process.env.GROQ_API_KEY;

const parser = new Parser({
  customFields: { item: [['media:content','mediaContent'],['media:thumbnail','mediaThumbnail']] }
});

const RSS_FEEDS = [
  { url: 'https://feeds.bbci.co.uk/news/world/rss.xml', name: 'BBC World', category: 'world' },
  { url: 'https://feeds.bbci.co.uk/sport/rss.xml', name: 'BBC Sport', category: 'sport' },
  { url: 'https://www.theguardian.com/artanddesign/rss', name: 'The Guardian Arts', category: 'arts' },
  { url: 'https://techcrunch.com/feed/', name: 'TechCrunch', category: 'tech' },
  { url: 'https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=10416', name: 'CNA Singapore', category: 'asia' },
  { url: 'https://feeds.bbci.co.uk/news/world/africa/rss.xml', name: 'BBC Africa', category: 'africa' },
  { url: 'https://gcaptain.com/feed/', name: 'gCaptain', category: 'maritime' }
];

function slugify(text) {
  return text.toString().toLowerCase()
    .replace(/\s+/g, '-').replace(/[^\w\-]+/g, '')
    .replace(/\-\-+/g, '-').replace(/^-+/, '').replace(/-+$/, '').slice(0, 80);
}

function extractImage(item) {
  if (item.mediaContent && item.mediaContent.$ && item.mediaContent.$.url) return item.mediaContent.$.url;
  if (item.mediaThumbnail && item.mediaThumbnail.$ && item.mediaThumbnail.$.url) return item.mediaThumbnail.$.url;
  if (item.enclosure && item.enclosure.url) return item.enclosure.url;
  const html = item['content:encoded'] || item.content || item.description || '';
  const m = html.match(/<img[^>]+src=["']([^"']+)["']/i);
  return m ? m[1] : null;
}

function generateImage(title) {
  return 'https://image.pollinations.ai/prompt/' +
    encodeURIComponent(title.slice(0, 80) + ', news photo, cinematic, realistic') +
    '?width=1024&height=576&nologo=true&seed=' + Math.floor(Math.random() * 99999);
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
  ]);
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// Очистка текста — убираем markdown, иероглифы, латиницу из русского
function cleanText(text, lang) {
  if (!text) return '';
  let result = text
    .replace(/\*\*/g, '').replace(/\*/g, '').replace(/#{1,6}\s/g, '')
    .replace(/\s+/g, ' ').trim();
  if (lang === 'ru') {
    result = result.replace(/[^\u0400-\u04FF0-9\s.,!?:;()\-–—"'«»%№\n]/g, '').trim();
  }
  // Гарантируем заглавную букву в начале
  if (result.length > 0) {
    result = result.charAt(0).toUpperCase() + result.slice(1);
  }
  return result;
}

const PROMPT = (title, content, category) => {
  const categoryHint = {
    sport: 'This is a SPORTS news story. Focus on the athletic achievement, competition, or sports development.',
    arts: 'This is an ARTS & CULTURE news story. Focus on the artistic, cultural, or creative aspects.',
    tech: 'This is a TECHNOLOGY news story. Focus on the innovation, impact, or technical development.',
    asia: 'This is a news story from ASIA. Focus on regional significance and global implications.',
    world: 'This is a WORLD news story. Focus on global significance and international impact.',
    africa: 'This is a news story from AFRICA. Focus on regional significance and global implications.',
    maritime: 'This is a MARITIME/SHIPPING news story. Focus on the industry, logistics, or nautical significance.'
  }[category] || '';

  return `You are a sharp, professional news journalist. ${categoryHint}

CRITICAL RULES:
- Use THIRD PERSON ONLY. Never use "I", "my", "me", "we", "our".
- EVERY sentence must have an explicit subject (who/what is doing the action). Never start a sentence with a verb without naming who performs it.
- Every field MUST start with a capital letter and be a complete, grammatically correct sentence.
- Russian text: ONLY Cyrillic characters, digits, standard punctuation. NO Latin letters, NO Chinese characters, NO markdown (* or **).
- English text: ONLY Latin characters. NO markdown.
- preview_en and preview_ru must each be ONE complete sentence starting with a capital letter that clearly states WHO did WHAT.
- full_en and full_ru must each contain exactly 7 complete sentences, each starting with a capital letter and each having a clear subject.

Rewrite this news. Return ONLY valid JSON:
{
  "title_en": "Complete headline starting with capital letter, max 85 chars",
  "title_ru": "Полный заголовок с заглавной буквы, максимум 85 символов",
  "preview_en": "One complete sentence starting with capital letter, summarizing the story",
  "preview_ru": "Одно полное предложение с заглавной буквы, кратко описывающее суть новости",
  "full_en": "Exactly 7 complete sentences. Sentence 1 starts with capital letter and hooks the reader. Sentence 2: core facts. Sentence 3: context. Sentence 4: significance. Sentence 5: broader implication. Sentence 6: practical angle. Sentence 7: memorable closing.",
  "full_ru": "Ровно 7 полных предложений на русском. Первое начинается с заглавной буквы и захватывает внимание. Второе: суть и факты. Третье: контекст. Четвёртое: значимость. Пятое: более широкий взгляд. Шестое: практический аспект. Седьмое: запоминающаяся концовка.",
  "meta_en": "SEO description in English, max 155 chars",
  "meta_ru": "SEO описание на русском без латиницы, максимум 155 символов"
}

Title: ${title}
Content: ${content.slice(0, 800)}`;
};

// Цепочка моделей: если первая недоступна (снята с поддержки, лимит, ошибка) — пробуем следующую
const GROQ_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];

async function callGroqWithModel(model, title, content, category) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + GROQ_KEY },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: PROMPT(title, content, category) }],
      temperature: 0.7,
      max_tokens: 2200,
      response_format: { type: 'json_object' }
    })
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error('Groq HTTP ' + res.status + ' (' + model + '): ' + err.slice(0, 200));
  }
  const data = await res.json();
  const parsed = JSON.parse(data.choices[0].message.content.trim());
  return {
    title_en: cleanText(parsed.title_en || '', 'en'),
    title_ru: cleanText(parsed.title_ru || '', 'ru'),
    preview_en: cleanText(parsed.preview_en || '', 'en'),
    preview_ru: cleanText(parsed.preview_ru || '', 'ru'),
    full_en: cleanText(parsed.full_en || '', 'en'),
    full_ru: cleanText(parsed.full_ru || '', 'ru'),
    meta_en: cleanText(parsed.meta_en || '', 'en'),
    meta_ru: cleanText(parsed.meta_ru || '', 'ru')
  };
}

async function callGroq(title, content, category) {
  if (!GROQ_KEY) throw new Error('No GROQ_API_KEY');
  let lastErr;
  for (const model of GROQ_MODELS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await withTimeout(callGroqWithModel(model, title, content, category), 30000);
      } catch (e) {
        console.warn('  ⚠️ Model failed:', model, 'attempt', attempt, '-', e.message);
        lastErr = e;
        if (attempt < 2) await sleep(1500);
      }
    }
  }
  throw lastErr;
}

function rssFallback(title, content) {
  const sentences = content.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).filter(s => s.length > 20);
  const full = sentences.slice(0, 7).join(' ');
  const preview = sentences[0] || title;
  const cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  return {
    title_en: cap(title.slice(0, 85)),
    title_ru: cap(title.slice(0, 85)),
    preview_en: cap(preview.slice(0, 200)),
    preview_ru: cap(preview.slice(0, 200)),
    full_en: cap(full || title),
    full_ru: cap(full || title),
    meta_en: title.slice(0, 155),
    meta_ru: title.slice(0, 155)
  };
}

async function fetchArticle(feed) {
  let feedData;
  try { feedData = await parser.parseURL(feed.url); }
  catch(e) { console.warn('Skip feed:', feed.name, e.message); return null; }

  let firstGood = null;

  for (const item of feedData.items.slice(0, 6)) {
    const rawContent = (item.contentSnippet || item.content || item.description || '')
      .replace(/<[^>]*>/g, '').trim();
    if (rawContent.length < 50) continue;

    const slug = slugify(item.title || '');
    if (!slug) continue;

    const image = extractImage(item) || generateImage(item.title || '');

    if (!firstGood) {
      firstGood = {
        slug,
        rawTitle: item.title || '',
        rawContent,
        image
      };
    }

    try {
      console.log('  AI [' + feed.category + ']:', (item.title || '').slice(0, 60));
      const result = await withTimeout(callGroq(item.title || '', rawContent, feed.category), 30000);
      if (!result || !result.full_en || result.full_en.length < 50) throw new Error('Empty result');
      console.log('  ✅ OK');
      return {
        slug,
        ...result,
        image_url: image,
        source_name: feed.name,
        category: feed.category,
        used_rss: false,
        created_at: new Date().toISOString()
      };
    } catch(e) {
      console.warn('  ❌ Groq:', e.message, '→ пробуем следующую новость из ленты');
    }
    await sleep(1000);
  }

  if (firstGood) {
    console.warn('  📰 Вся лента без Groq → RSS fallback:', firstGood.rawTitle.slice(0, 60));
    const fallbackResult = rssFallback(firstGood.rawTitle, firstGood.rawContent);
    return {
      slug: firstGood.slug,
      ...fallbackResult,
      image_url: firstGood.image,
      source_name: feed.name,
      category: feed.category,
      used_rss: true,
      _raw: { title: firstGood.rawTitle, content: firstGood.rawContent },
      created_at: new Date().toISOString()
    };
  }
  return null;
}

async function main() {
  console.log('=== NEWS PARSER START ===');
  console.log('Groq:', GROQ_KEY ? '✅' : '❌ missing');

  const articles = [];
  const seen = new Set();

  for (const feed of RSS_FEEDS) {
    if (articles.length >= 7) break;
    console.log('\nFeed:', feed.name, '(' + feed.category + ')');
    const art = await fetchArticle(feed);
    if (art && !seen.has(art.slug)) {
      seen.add(art.slug);
      articles.push(art);
    }
    await new Promise(r => setTimeout(r, 2000));
  }

  // Второй проход: ещё раз пробуем перевести статьи, где Groq не сработал
  for (const a of articles) {
    if (!a.used_rss || !a._raw) continue;
    try {
      console.log('RETRY [' + a.category + ']:', a.title_en.slice(0, 60));
      const result = await withTimeout(callGroq(a._raw.title, a._raw.content, a.category), 30000);
      if (result && result.full_en && result.full_en.length >= 50) {
        Object.assign(a, result, { used_rss: false });
        console.log('  ✅ retry OK');
      }
    } catch (e) {
      console.warn('  ❌ retry:', e.message);
    }
    await sleep(2000);
  }
  for (const a of articles) { delete a._raw; }

  const summary = articles.map(a => '[' + a.category + '] ' + (a.used_rss ? '(RSS)' : '(AI)') + ' ' + a.source_name).join(', ');
  console.log('\nResult:', articles.length, 'articles');
  console.log(summary);
  fs.writeFileSync('news.json', JSON.stringify({ updated: new Date().toISOString(), articles }, null, 2));
  console.log('=== DONE ===');
}

main().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
