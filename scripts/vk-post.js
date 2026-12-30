#!/usr/bin/env node
/* vk-post.js — автопубликация новых статей из news.json в сообщество ВКонтакте (клуб 238285024).
   Требует секрет VK_TOKEN. Не ломает пайплайн: ошибки -> предупреждение, exit 0. */
'use strict';
const fs = require('fs'); const path = require('path'); const os = require('os');
const { execFileSync } = require('child_process');
const GROUP_ID = 238285024;
const BLOG_URL = 'https://www.internationals.site/blog.html';
const API = 'https://api.vk.com/method/'; const API_VERSION = '5.199';
const MAX_POSTS_PER_RUN = 3; const STATE_MAX = 500;
const NEWS_PATH = path.join(__dirname, '..', 'news.json');
const STATE_PATH = path.join(__dirname, 'vk-state.json');
function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }
async function api(method, params, token){
  const body = new URLSearchParams({ ...params, access_token: token, v: API_VERSION });
  const res = await fetch(API + method, { method: 'POST', body });
  const json = await res.json();
  if (json.error) { const e = new Error(method + ': [' + json.error.error_code + '] ' + json.error.error_msg); throw e; }
  return json.response;
}
function loadState(){ try { return new Set(JSON.parse(fs.readFileSync(STATE_PATH,'utf8'))); } catch { return new Set(); } }
function saveState(set){ fs.writeFileSync(STATE_PATH, JSON.stringify([...set].slice(-STATE_MAX), null, 2) + '\n'); }
function cropBottom(src, dst, px){
  execFileSync('ffmpeg', ['-y','-i',src,'-vf','crop=iw:ih-'+px+':0:0','-q:v','2',dst], { stdio: ['ignore','ignore','pipe'] });
}
async function uploadPhoto(group_id, imgBuf, token){
  const up = await api('photos.getWallUploadServer', { group_id }, token);
  const form = new FormData();
  form.append('photo', new Blob([imgBuf], { type: 'image/jpeg' }), 'post.jpg');
  const upJson = await (await fetch(up.upload_url, { method:'POST', body: form })).json();
  if (!upJson || !upJson.photo || upJson.photo === '[]') throw new Error('загрузка фото не принята');
  const saved = await api('photos.saveWallPhoto', { group_id, server: upJson.server, photo: upJson.photo, hash: upJson.hash }, token);
  if (!saved || !saved[0]) throw new Error('saveWallPhoto пуст');
  return 'photo' + saved[0].owner_id + '_' + saved[0].id;
}
function fmtMessage(a){
  const title = a.title_ru || a.title_en || 'Новость';
  let preview = (a.preview_ru || a.preview_en || '').trim();
  if (preview.length > 600) preview = preview.slice(0, 597).trimEnd() + '…';
  return [title, '', preview, '', 'Читать полностью: ' + BLOG_URL, '', '#новости #internationals'].join('\n');
}
async function main(){
  const token = process.env.VK_TOKEN;
  if (!token) { console.log('  ⚠️ VK_TOKEN не задан — постинг в ВК пропущен'); return; }
  let articles;
  try { const news = JSON.parse(fs.readFileSync(NEWS_PATH,'utf8')); articles = Array.isArray(news) ? news : (news.articles || []); }
  catch (e) { console.log('  ⚠️ news.json не прочитан: ' + e.message); return; }
  const state = loadState();
  const fresh = articles.filter(a => a && a.slug && !state.has(a.slug) && (a.title_ru || a.title_en)).slice(0, MAX_POSTS_PER_RUN);
  if (!fresh.length) { console.log('  ℹ️ Новых статей для ВК нет'); return; }
  try {
    const g = await api('groups.getById', { group_id: String(GROUP_ID), fields: 'members_count' }, token);
    const info = (g.groups || [])[0];
    console.log('  ℹ️ ВК: группа «' + (info ? info.name : GROUP_ID) + '», подписчиков: ' + (info ? info.members_count : '?'));
  } catch (e) { console.log('  ⚠️ VK_TOKEN не принят (' + e.message + ') — постинг пропущен'); return; }
  for (const a of fresh) {
    const attachments = [];
    if (a.image_url) {
      const src = path.join(os.tmpdir(), 'vk-src-' + a.slug.slice(0,40) + '.jpg');
      const dst = path.join(os.tmpdir(), 'vk-dst-' + a.slug.slice(0,40) + '.jpg');
      try {
        const res = await fetch(a.image_url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        fs.writeFileSync(src, Buffer.from(await res.arrayBuffer()));
        cropBottom(src, dst, 28);
        attachments.push(await uploadPhoto(GROUP_ID, fs.readFileSync(dst), token));
        console.log('  🖼 картинка приложена: ' + a.slug.slice(0,50));
      } catch (e) { console.log('  ⚠️ картинка не приложена: ' + e.message); }
      finally { for (const p of [src,dst]) { try { fs.unlinkSync(p); } catch {} } }
    }
    try {
      const post = await api('wall.post', { owner_id: -GROUP_ID, from_group: 1, message: fmtMessage(a),
        ...(attachments.length ? { attachments: attachments.join(',') } : {}) }, token);
      console.log('  ✅ ВК: пост id=' + post.post_id + ' — ' + a.slug.slice(0,60));
      state.add(a.slug);
    } catch (e) { console.log('  ⚠️ ВК: пост не опубликован (' + a.slug.slice(0,50) + '): ' + e.message); }
    await sleep(1500);
  }
  saveState(state);
}
main().catch(e => { console.log('  ⚠️ VK posting отключён: ' + e.message); process.exit(0); });
