#!/usr/bin/env node
/* make-clip.js — сборка вертикального клипа из свежих статей news.json для VK и YouTube.
   1080x1920, до 4 кадров по 5 сек, заголовок на 1-м кадре, субтитры на остальных.
   Картинки берутся из локальной media/ (создаёт парсер), интернет — запасной путь.
   Музыка: Calli.mp3 с internationals.click, ротация 9 отрезков.
   Путь ролика пишет в clips/latest.txt для yt-post.js. Ошибки -> предупреждение, exit 0. */
'use strict';
const fs = require('fs'); const path = require('path'); const os = require('os');
const { execFileSync } = require('child_process');
const NEWS_PATH = path.join(__dirname, '..', 'news.json');
const STATE_PATH = path.join(__dirname, 'clip-state.json');
const CLIPS_DIR = path.join(__dirname, '..', 'clips');
const MUSIC_URL = 'https://internationals.click/Calli.mp3';
const OFFSETS = [8, 130, 220, 283, 400, 520, 565, 640, 695];
const FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
const W = 1080, H = 1920, DUR = 5;
function loadState(){ try { return JSON.parse(fs.readFileSync(STATE_PATH,'utf8')); } catch { return { count: 0, used: [] }; } }
function saveState(st){ fs.writeFileSync(STATE_PATH, JSON.stringify({ count: st.count, used: st.used.slice(-40) }, null, 2) + '\n'); }
function wrap(text, width, maxlines){
  const lines = []; let cur = '';
  for (const w_ of String(text||'').trim().split(/\s+/)) {
    if ((cur + ' ' + w_).trim().length > width) { lines.push(cur); cur = w_; } else { cur = (cur + ' ' + w_).trim(); }
  }
  if (cur) lines.push(cur);
  return lines.slice(0, maxlines).join('\n');
}
function firstSentence(p){
  const s = String(p||'').trim().split(/(?<=[.!?])\s+/).filter(x => x.length > 10);
  return s[0] || String(p||'').trim();
}
async function main(){
  try {
    if (!fs.existsSync(FONT)) { console.log('  ⚠️ шрифт DejaVu не найден — клип не собирается'); return; }
    const news = JSON.parse(fs.readFileSync(NEWS_PATH,'utf8'));
    const articles = Array.isArray(news) ? news : (news.articles || []);
    const st = loadState();
    const used = new Set(st.used);
    let pick = articles.filter(a => a && a.slug && !used.has(a.slug) && a.image_url);
    if (pick.length < 4) pick = pick.concat(articles.filter(a => !pick.includes(a) && a.image_url));
    pick = pick.slice(0, 4);
    if (pick.length < 2) { console.log('  ℹ️ Для клипа не набралось статей — пропускаю'); return; }
    fs.mkdirSync(CLIPS_DIR, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-'));
    const imgs = [];
    for (let i = 0; i < pick.length; i++) {
      const localImg = path.join(__dirname, '..', 'media', path.basename(pick[i].image_url));
      if (!fs.existsSync(localImg)) continue;
      const crop = path.join(tmp, 'c' + i + '.jpg');
      execFileSync('ffmpeg', ['-y','-i',localImg,'-vf','crop=iw:ih-28:0:0','-q:v','2',crop], { stdio: ['ignore','ignore','pipe'] });
      imgs.push(crop);
      console.log('  🖼 кадр из media/: ' + path.basename(pick[i].image_url));
    }
    if (imgs.length < 2) { console.log('  ⚠️ Картинок нет — клип пропущен'); return; }
    const titleText = path.join(tmp, 't.txt');
    fs.writeFileSync(titleText, wrap(pick[0].title_ru || pick[0].title_en || 'Новости', 22, 5));
    const files = [];
    for (let i = 0; i < imgs.length; i++) {
      let vf = 'scale=' + W + ':' + H + ':force_original_aspect_ratio=increase,crop=' + W + ':' + H +
        ',fade=t=in:st=0:d=0.4,fade=t=out:st=' + (DUR-0.4) + ':d=0.4,setsar=1';
      if (i === 0) {
        vf += ',drawtext=fontfile=' + FONT + ':textfile=' + titleText + ':fontcolor=white:fontsize=60:line_spacing=14:box=1:boxcolor=black@0.6:boxborderw=26:x=(w-text_w)/2:y=h-380';
      } else {
        const stf = path.join(tmp, 's' + i + '.txt');
        fs.writeFileSync(stf, wrap(firstSentence(pick[i].preview_ru || pick[i].preview_en), 30, 3));
        vf += ',drawtext=fontfile=' + FONT + ':textfile=' + stf + ':fontcolor=white:fontsize=48:line_spacing=12:box=1:boxcolor=black@0.6:boxborderw=24:x=(w-text_w)/2:y=h-300';
      }
      const seg = path.join(tmp, 'seg' + i + '.mp4');
      execFileSync('ffmpeg', ['-y','-loop','1','-i',imgs[i],'-t',String(DUR),'-r','30','-vf',vf,
        '-c:v','libx264','-pix_fmt','yuv420p',seg], { stdio: ['ignore','ignore','pipe'] });
      files.push(seg);
    }
    const listFile = path.join(tmp, 'files.txt');
    fs.writeFileSync(listFile, files.map(f => "file '" + f + "'").join('\n'));
    const noaudio = path.join(tmp, 'video_noaudio.mp4');
    execFileSync('ffmpeg', ['-y','-f','concat','-safe','0','-i',listFile,'-c','copy',noaudio], { stdio: ['ignore','ignore','pipe'] });
    const mp3 = path.join(tmp, 'calli.mp3');
    const res = await fetch(MUSIC_URL, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error('Calli.mp3 HTTP ' + res.status);
    fs.writeFileSync(mp3, Buffer.from(await res.arrayBuffer()));
    const offset = OFFSETS[st.count % OFFSETS.length];
    const audio = path.join(tmp, 'audio.m4a');
    execFileSync('ffmpeg', ['-y','-ss',String(offset),'-t','20','-i',mp3,
      '-af','afade=t=in:st=0:d=1.5,afade=t=out:st=18:d=2,volume=8dB','-ar','44100','-ac','2','-c:a','aac','-b:a','128k',audio],
      { stdio: ['ignore','ignore','pipe'] });
    const out = path.join(CLIPS_DIR, 'clip-' + pick[0].slug.slice(0,60) + '.mp4');
    execFileSync('ffmpeg', ['-y','-i',noaudio,'-i',audio,'-c:v','copy','-c:a','aac','-shortest','-movflags','+faststart',out],
      { stdio: ['ignore','ignore','pipe'] });
    fs.writeFileSync(path.join(CLIPS_DIR, 'latest.txt'), out + '\n');
    st.count += 1; st.used.push(...pick.map(a => a.slug)); saveState(st);
    console.log('  🎬 Клип готов: ' + path.basename(out) + ' (' + imgs.length + ' кадров, отрезок музыки #' + (st.count % OFFSETS.length) + ' c ' + offset + 'с)');
  } catch (e) { console.log('  ⚠️ make-clip: ' + e.message + ' — клип пропущен'); }
}
main();
