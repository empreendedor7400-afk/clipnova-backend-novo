'use strict';
const express = require('express');
const { execFile, spawn } = require('node:child_process');
const { URL } = require('node:url');

const app = express();
app.use(express.json());

const ALLOWED_ORIGINS = String(process.env.ALLOWED_ORIGINS || '')
  .split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);

/* ---------- CORS ---------- */
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

/* ---------- Health check ---------- */
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'clipnova', originsConfigured: ALLOWED_ORIGINS.length > 0 });
});

/* ---------- Extrair informações do vídeo ---------- */
function ytdlpInfo(url) {
  return new Promise((resolve, reject) => {
    execFile('yt-dlp', ['-J', '--no-warnings', '--no-playlist', url],
      { maxBuffer: 50 * 1024 * 1024, timeout: 60000 },
      (err, stdout) => {
        if (err) return reject(new Error('yt-dlp falhou: ' + (err.stderr || err.message)));
        try {
          const info = JSON.parse(stdout);
          const formats = (info.formats || [])
            .filter(f => f.vcodec !== 'none' || f.acodec !== 'none')
            .map(f => ({
              id: f.format_id,
              label: f.format_note || f.format_id,
              ext: f.ext,
              size: f.filesize || f.filesize_approx || null,
              vcodec: f.vcodec,
              acodec: f.acodec,
            }));
          resolve({
            video: {
              name: info.title || 'video',
              duration: info.duration,
              thumbnail: info.thumbnail,
            },
            options: formats,
          });
        } catch (e) {
          reject(new Error('Falha ao analisar resposta do yt-dlp'));
        }
      });
  });
}

/* ---------- POST /api/analyze ---------- */
app.post('/api/analyze', async (req, res) => {
  try {
    const { url } = req.body || {};
    if (!url || typeof url !== 'string') {
      return res.status(400).json({ ok: false, error: { code: 'INVALID_URL', message: 'Link inválido.' } });
    }
    const info = await ytdlpInfo(url);
    res.json({ ok: true, supported: true, ...info });
  } catch (e) {
    res.status(502).json({ ok: false, error: { code: 'UPSTREAM', message: e.message } });
  }
});

/* ---------- GET /api/download (streaming) ---------- */
app.get('/api/download', (req, res) => {
  const { url, quality } = req.query;
  if (!url) return res.status(400).json({ ok: false, error: { code: 'INVALID_URL', message: 'Link em falta.' } });

  // 选择格式：如果 quality 是 "best" 或空，用最佳质量
  const format = quality && quality !== 'best' ? quality : 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best';

  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Content-Disposition', 'attachment; filename="clipnova-video.mp4"');

  const proc = spawn('yt-dlp', [
    '-f', format,
    '--no-playlist',
    '-o', '-',          // 输出到 stdout
    url,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  proc.stdout.pipe(res);

  proc.stderr.on('data', (d) => console.error('[yt-dlp]', d.toString()));
  proc.on('error', () => { if (!res.headersSent) res.status(502).json({ ok: false, error: { code: 'UPSTREAM', message: 'yt-dlp não encontrado.' } }); });
  req.on('close', () => proc.kill('SIGTERM'));
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, '0.0.0.0', () => console.log(`ClipNova backend v2 na porta ${port}`));