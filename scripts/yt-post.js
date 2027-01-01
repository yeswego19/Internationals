#!/usr/bin/env node
/* yt-post.js — загрузка готового клипа (clips/latest.txt) на YouTube как Shorts.
   Требует секреты YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN.
   Ошибки -> предупреждение, exit 0. */
'use strict';
const fs = require('fs'); const path = require('path');
const CLIPS_DIR = path.join(__dirname, '..', 'clips');
const NEWS_PATH = path.join(__dirname, '..', 'news.json');
async function refresh(clientId){
  const r = await fetch('https://oauth2.googleapis.com/token', { method:'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: process.env.YT_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: process.env.YT_REFRESH_TOKEN }) });
  const j = await r.json();
  if (!j.access_token) throw new Error('refresh_token: ' + (j.error_description || j.error || 'нет ответа'));
  return j.access_token;
}
function meta(a){
  const title = String(a.title_ru || a.title_en || 'Новости').slice(0, 95);
  let desc = (a.preview_ru || a.preview_en || '').trim().slice(0, 600);
  desc += '\n\nЧитать полностью: https://www.internationals.site/blog.html\n#Shorts #новости #internationals';
  return { snippet: { title, description: desc, tags: ['новости','internationals','переводы'], categoryId: '25' },
    status: { privacyStatus: 'public', selfDeclaredMadeForKids: false } };
}
async function main(){
  const { YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN } = process.env;
  if (!YT_CLIENT_ID || !YT_CLIENT_SECRET || !YT_REFRESH_TOKEN) { console.log('  ⚠️ YT-секреты не заданы — загрузка в YouTube пропущена'); return; }
  try {
    const latest = path.join(CLIPS_DIR, 'latest.txt');
    if (!fs.existsSync(latest)) { console.log('  ℹ️ Клипа нет — YouTube пропущен'); return; }
    const clip = path.basename(fs.readFileSync(latest, 'utf8').trim());
    if (!clip || !fs.existsSync(clip)) { console.log('  ℹ️ Файл клипа не найден'); return; }
    const news = JSON.parse(fs.readFileSync(NEWS_PATH,'utf8'));
    const articles = Array.isArray(news) ? news : (news.articles || []);
    const a = articles[0] || {};
    const token = await refresh(YT_CLIENT_ID);
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(meta(a))], { type: 'application/json' }));
    form.append('file', new Blob([fs.readFileSync(clip)], { type: 'video/mp4' }), path.basename(clip));
    const res = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=multipart&part=snippet,status', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form });
    const j = await res.json();
    if (j.error) throw new Error('YouTube: ' + (j.error.message || JSON.stringify(j.error)));
    console.log('  ✅ YouTube: видео опубликовано https://youtu.be/' + j.id + ' — ' + (a.slug || '').slice(0,50));
  } catch (e) { console.log('  ⚠️ yt-post: ' + e.message + ' — YouTube пропущен'); }
}
main();
