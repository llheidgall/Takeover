// 会话日志落盘：把服务端的诊断输出同时写进 logs/server-<时间戳>.log。
// 试玩后可以直接 `node tools/analyze-session-log.mjs logs/*.log` 读问题，
// 而不是翻终端找已经滚掉的几屏输出。
import { createWriteStream, mkdirSync } from 'node:fs';
import path from 'node:path';

const stamp = (d) => {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

export function createLogger({ dir, prefix = 'server', maxBytes = 8 * 1024 * 1024 } = {}) {
  if (!dir) throw new Error('createLogger: dir required');
  mkdirSync(dir, { recursive: true });
  const started = new Date();
  const file = path.join(dir, `${prefix}-${stamp(started)}.log`);
  // 每次起服务一个新文件，试玩日志不会混进上一次的旧局
  const stream = createWriteStream(file, { flags: 'a', encoding: 'utf8' });
  let bytes = 0;
  let warned = false;

  stream.on('error', (err) => {
    // 日志写不进去不该弄死对局：警告一次，之后继续只写控制台
    if (!warned) {
      warned = true;
      console.error(`[logfile] write failed: ${err.message}`);
    }
  });

  return {
    path: file,
    log(...parts) {
      if (stream.destroyed) return;
      const text = parts.map(p => typeof p === 'string' ? p : JSON.stringify(p)).join(' ');
      const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${text}\n`;
      bytes += Buffer.byteLength(line);
      if (bytes > maxBytes) {
        // 单文件封顶，超过就停止追加，避免长试玩刷满磁盘
        if (!warned) { warned = true; console.error('[logfile] size cap reached, further lines go to console only'); }
        return;
      }
      stream.write(line);
    },
    close() {
      if (!stream.destroyed) stream.end();
    },
  };
}
