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

function hashSeed(text) {
  let h = 0;
  for (let i = 0; i < text.length; i++) { h = (h * 31 + text.charCodeAt(i)) >>> 0; }
  return h % 99999;
}

// Единый визуальный стиль всего новостного блога
const STYLE_SUFFIX = 'editorial news illustration, painterly digital art, muted color palette, soft cinematic lighting, wide 16:9 composition, no text, no letters, no watermark, no identifiable faces of real people, no brand logos, no graphic violence, high detail, professional magazine quality';

function buildImagePrompt(description, category) {
  const cat = {
    sport: 'sports scene',
    arts: 'art and culture scene',
    tech: 'technology scene',
    asia: 'eastern asian cityscape',
    world: 'world affairs scene',
    africa: 'african cityscape',
    maritime: 'ships and open sea scene'
  }[category] || 'news scene';
  return ((description || '').trim() + ', ' + cat + ', ' + STYLE_SUFFIX).slice(0, 900);
}

function generateImage(promptText, slug) {
  return 'https://image.pollinations.ai/prompt/' +
    encodeURIComponent(promptText) +
    '?width=1024&height=576&nologo=true&safe=true&seed=' + hashSeed(slug) + '&model=flux';
}

// Кэш картинок: скачиваем сгенерированное изображение к себе (репозиторий),
// чтобы посетители видели его с нашего домена — без VPN и заблокированных CDN
const MEDIA_BASE = 'https://internationals.click/media/';
const MEDIA_DIR = 'media';

// --- Pollinations free tier: 1 генерация в 45 секунд, выдерживаем интервал ---
let lastImageRequest = 0;
const IMAGE_INTERVAL_MS = 46000;

async function cacheImage(url, slug) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      if (!url) return null;
      // если картинка уже есть в media/ — не перегенерируем (ручные замены сохраняются)
      try {
        const prefix = slug.slice(0, 60);
        const existing = fs.readdirSync(MEDIA_DIR).find(function (f) {
          return f.startsWith(prefix) && /\.(jpg|png|webp)$/i.test(f);
        });
        if (existing) {
          console.log('  ♻️ image already cached:', existing);
          return MEDIA_BASE + existing;
        }
      } catch (e) {}
      const sinceLast = Date.now() - lastImageRequest;
      const wait = IMAGE_INTERVAL_MS - sinceLast;
      if (lastImageRequest > 0 && wait > 0) {
        console.log('  ⏳ pollinations rate limit: ждём ' + Math.ceil(wait / 1000) + ' c');
        await sleep(wait + 1000);
      }
      lastImageRequest = Date.now();
      const res = await withTimeout(fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }), 60000);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = await res.buffer();
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const isJpg = buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xD8;
      const isPng = buf.length > 4 && buf[0] === 0x89 && buf[1] === 0x50;
      const isWebp = buf.length > 12 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50;
      if (!(isJpg || isPng || isWebp) || buf.length < 5000) throw new Error('bad image data (' + ct + ', ' + buf.length + ' B)');
      const ext = isPng ? 'png' : (isWebp ? 'webp' : 'jpg');
      const name = slug.slice(0, 60) + '.' + ext;
      fs.mkdirSync(MEDIA_DIR, { recursive: true });
      fs.writeFileSync(MEDIA_DIR + '/' + name, buf);
      console.log('  🖼️ image cached:', name, '(' + buf.length + ' B)');
      return MEDIA_BASE + name;
    } catch (e) {
      console.warn('  ⚠️ image attempt ' + attempt + '/4 failed:', e.message);
      if (attempt < 4) await sleep(46000);
    }
  }
  return null;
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
  "meta_ru": "SEO описание на русском без латиницы, максимум 155 символов",
  "image_prompt": "ONE short English sentence describing an editorial illustration for this story: the scene, mood and colors. Generic people only (silhouettes, no identifiable real faces), no text or letters in the image, no brand logos, no graphic violence."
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
    meta_ru: cleanText(parsed.meta_ru || '', 'ru'),
    image_prompt: cleanText(parsed.image_prompt || '', 'en')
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

    if (!firstGood) {
      firstGood = {
        slug,
        rawTitle: item.title || '',
        rawContent
      };
    }

    try {
      console.log('  AI [' + feed.category + ']:', (item.title || '').slice(0, 60));
      const result = await withTimeout(callGroq(item.title || '', rawContent, feed.category), 30000);
      if (!result || !result.full_en || result.full_en.length < 50) throw new Error('Empty result');
      console.log('  ✅ OK');
      const { image_prompt: imgDesc, ...resultText } = result;
      const imgPrompt = buildImagePrompt(
        (imgDesc && imgDesc.length > 20) ? imgDesc : (item.title || ''),
        feed.category
      );
      const cached = await cacheImage(generateImage(imgPrompt, slug), slug);
      return {
        slug,
        ...resultText,
        image_url: cached,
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
    const cachedFb = await cacheImage(generateImage(buildImagePrompt(firstGood.rawTitle, feed.category), firstGood.slug), firstGood.slug);
    return {
      slug: firstGood.slug,
      ...fallbackResult,
      image_url: cachedFb,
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
  for (const a of articles) { delete a._raw; delete a.image_prompt; }

  const summary = articles.map(a => '[' + a.category + '] ' + (a.used_rss ? '(RSS)' : '(AI)') + ' ' + a.source_name).join(', ');
  console.log('\nResult:', articles.length, 'articles');
  console.log(summary);
  try {
    if (fs.existsSync(MEDIA_DIR)) {
      const used = new Set(articles.map(a => (a.image_url || '').replace(MEDIA_BASE, '')));
      for (const f of fs.readdirSync(MEDIA_DIR)) {
        if (!used.has(f)) { try { fs.unlinkSync(MEDIA_DIR + '/' + f); } catch (e) {} }
      }
    }
  } catch (e) {}

  fs.writeFileSync('news.json', JSON.stringify({ updated: new Date().toISOString(), articles }, null, 2));
  console.log('=== DONE ===');
}

main().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
