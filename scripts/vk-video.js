#!/usr/bin/env node
// vk-video.js — публикация клипа в «Видео» группы ВКонтакте.
// Авторизация: refresh_token (зашифрован в scripts/vk-refresh.enc ключом VK_STATE_KEY).
// VK ID access_token привязан к IP — поэтому refresh и все вызовы делаются здесь же, на раннере.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GROUP_ID = 238285024;
const CLIENT_ID = process.env.VK_CLIENT_ID;
const DEVICE_ID = process.env.VK_DEVICE_ID;
const KEY_HEX = process.env.VK_STATE_KEY;
const ENC_PATH = path.join(__dirname, 'vk-refresh.enc');
const REDIRECT_URI = 'https://oauth.vk.com/blank.html';
const SITE = 'https://internationals.site/blog.html';

const log = (s) => console.log(s);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function post(url, params, extraHeaders = {}) {
  const body = new URLSearchParams(params).toString();
  const r = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...extraHeaders } });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = { _raw: text.slice(0, 300) }; }
  return data;
}

async function vkMethod(method, token, params) {
  const p = { ...params, access_token: token, v: '5.199' };
  const r = await fetch('https://api.vk.com/method/' + method + '?' + new URLSearchParams(p));
  return r.json();
}

function decryptRT(keyHex, file) {
  const key = Buffer.from(keyHex, 'hex');
  const blob = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
  const nonce = blob.subarray(0, 12);
  const ct = blob.subarray(12);
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  d.setAAD(Buffer.from('vk'));
  d.setAuthTag(ct.subarray(ct.length - 16));
  return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString('utf8');
}

function encryptRT(keyHex, rt) {
  const key = Buffer.from(keyHex, 'hex');
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce);
  c.setAAD(Buffer.from('vk'));
  const out = Buffer.concat([c.update(rt, 'utf8'), c.final(), c.getAuthTag()]);
  fs.writeFileSync(ENC_PATH, Buffer.concat([nonce, out]).toString('base64') + '\n');
}

async function getAccessToken() {
  if (!CLIENT_ID || !DEVICE_ID || !KEY_HEX) { log('ℹ️ VK пропущен: не заданы VK_CLIENT_ID / VK_DEVICE_ID / VK_STATE_KEY'); return null; }
  if (!fs.existsSync(ENC_PATH)) { log('ℹ️ VK пропущен: нет scripts/vk-refresh.enc (нужна первичная авторизация)'); return null; }
  const rt = decryptRT(KEY_HEX, ENC_PATH);
  const r = await post('https://id.vk.com/oauth2/auth', {
    grant_type: 'refresh_token', refresh_token: rt, client_id: CLIENT_ID, device_id: DEVICE_ID, redirect_uri: REDIRECT_URI,
  });
  if (!r.access_token) { log('⚠️ VK refresh не удался:', JSON.stringify(r).slice(0, 300)); return null; }
  encryptRT(KEY_HEX, r.refresh_token); // новый refresh_token сразу сохранён (закоммитится в конце прогона)
  log('✅ VK refresh OK (новый refresh_token сохранён)');
  return r.access_token;
}

async function main() {
  try {
    const token = await getAccessToken();
    if (!token) return;
    const latest = path.basename(fs.readFileSync('clips/latest.txt', 'utf8').trim());
    const clipPath = path.join('clips', latest);
    if (!fs.existsSync(clipPath)) { log('⚠️ VK пропущен: клипа нет:', latest); return; }
    const slug = latest.replace(/^clip-/, '').replace(/\.mp4$/, '');
    let title = 'Internationals — мировые новости', desc = 'Мировые новости по-русски: ' + SITE;
    try {
      const news = JSON.parse(fs.readFileSync('news.json', 'utf8'));
      const a = (news.articles || []).find(x => x.slug === slug);
      if (a) { title = a.title_ru || title; desc = (a.preview_ru ? a.preview_ru + ' ' : '') + SITE; }
    } catch {}
    if (title.length > 96) title = title.slice(0, 96) + '…';
    const save = await vkMethod('video.save', token, { group_id: GROUP_ID, name: title, description: desc, wallpost: 0 });
    if (save.error) { log('❌ VK video.save:', save.error.error_msg); return; }
    log('🎬 VK video.save OK, загружаю файл:', latest);
    const up = save.response.upload_url;
    const fd = new FormData();
    fd.append('video_file', new Blob([fs.readFileSync(clipPath)]), latest);
    let upRes;
    for (let i = 0; i < 3; i++) {
      const r = await fetch(up, { method: 'POST', body: fd });
      upRes = await r.json();
      if (upRes.owner_id) break;
      fd.append('video_file', new Blob([fs.readFileSync(clipPath)]), latest);
      await sleep(3000);
    }
    if (!upRes.owner_id) { log('❌ VK загрузка видео не удалась:', JSON.stringify(upRes).slice(0, 300)); return; }
    log('✅ VK видео загружено: video' + upRes.owner_id + '_' + upRes.video_id);
    const post = await vkMethod('wall.post', token, {
      owner_id: -GROUP_ID, from_group: 1, message: '🎬 ' + title + '\n\n👉 ' + SITE,
      attachments: 'video' + upRes.owner_id + '_' + upRes.video_id,
    });
    if (post.error) { log('❌ VK wall.post:', post.error.error_msg); return; }
    log('✅ VK пост с видео опубликован: id=' + post.response.post_id);
  } catch (e) {
    log('⚠️ VK video: ошибка', e && e.message ? e.message : String(e));
  }
}

main();
