// Final Zone - servidor de Sala Personalizada (todos contra todos / equipes)
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib');
const { WebSocketServer } = require('ws');
const PORT = process.env.PORT || 3000;

// ---- Jogo: lê o HTML e aplica os ajustes na memória (o arquivo original não muda) ----
let html = fs.readFileSync(path.join(__dirname, 'FINAL_ZONE_COMPLETO.html'), 'utf8');
const patch = (de, para) => {
  if (!html.includes(de)) throw new Error('Versão do jogo diferente, trecho não encontrado: ' + de);
  html = html.replace(de, () => para);
};
// o celular avisa o dano que causou
patch('function damage(a,d,from,head=false){', "function damage(a,d,from,head=false){\n if(NET.on){if(from===me&&a!==me&&a.pid&&!a.dead&&!mates(a,me))REDE.envia({k:'dano',a:a.pid,d,c:head?1:0,w:me.guns[me.slot]});return}");
// avisa o tiro, para os outros ouvirem e verem
patch('recoil(w);shotFx(me)}', "recoil(w);shotFx(me);if(NET.on&&me.shotDir){const s=me.shotDir;REDE.envia({k:'tiro',w,p:[cam.x+s.x*60,cam.y+s.y*60,cam.z+s.z*60]})}}");
// o servidor não conhece o relevo: a altura do nascimento é calculada no celular
patch('const a=netDe(m.id);if(!a)return;const g=m.g', 'const a=netDe(m.id);if(!a)return;if(m.y===null)m.y=ground(m.x,m.z);const g=m.g');
// envia a própria posição junto com os comandos
patch("REDE.envia({k:'i',n:NET.f0,q:NET.fila})", "REDE.envia({k:'i',eu:[me.x,me.y,me.z,me.face,(me.pose&3)|(aim?4:0)|(me.air?8:0)|(me.swim?32:0)|(me.reload>0?64:0),me.act||0,me.left||0,me.dur||0,me.slot]})");
const pagina = Buffer.from(html), pagGz = zlib.gzipSync(pagina);

const web = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/fz') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"fz":1}');
  if (url !== '/') return res.writeHead(404).end();
  const gz = /gzip/.test(req.headers['accept-encoding'] || '');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...(gz && { 'content-encoding': 'gzip' }) });
  res.end(gz ? pagGz : pagina);
});

// ---- Salas ----
const CIDADES = [[-343,-349,'BRISA'],[124,-409,'ALTO'],[430,-57,'MARÉ'],[-113,-188,'SERRA'],[-279,151,'VALE'],[-114,375,'AURORA'],[236,382,'ENSEADA'],[419,-444,'FAROL'],[234,-191,'BOSQUE']];
const ARMAS = [[0,3,2],[1,19,4],[3,-1,-1],[2,20,-1],[4,21,-1]];
const OI = { k: 'oi', cidades: CIDADES.map(c => c[2]), armas: ['Fuzil, sniper e escopeta','SMG, carabina e pistola','Só sniper','Escopetas','Pistola e revólver'], alvos: [5,10,15,25,40], tempos: [3,5,8,12], alvos1: [3,5,7,10], todas: [], x1: 0, itens: 0 };
const salas = new Map(), agora = () => performance.now(), RAIO = 90;

const num = (v, min, max, pad) => Number.isFinite(+v) ? Math.min(max, Math.max(min, +v)) : pad;
const opcoes = o => ({ cidade: Math.floor(num(o?.cidade,-1,8,-1)), armas: Math.floor(num(o?.armas,0,4,0)), times: !!o?.times,
  abates: num(o?.abates,1,40,15), tempo: num(o?.tempo,1,12,8), max: num(o?.max,2,10,8), x1: false, itens: 0, rodadas: 5 });
const manda = (ws, m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
const todos = (s, m, menos) => s.js.forEach(j => j !== menos && manda(j.ws, m));
const lista = s => s.js.forEach(j => manda(j.ws, { k: 'sala', cod: s.cod, eu: j.id, dono: s.dono, op: s.op,
  js: s.js.map(({ id, nome, hero, look, skins, arm, time, k, m }) => ({ id, nome, hero, look, skins, arm, time, k, m, on: true })) }));
const placar = s => ({ js: s.js.map(j => [j.id, j.k, j.m]), t: [...s.t], falta: Math.max(0, (s.fim - agora()) / 1000) });
const vai = s => ({ k: 'vai', ...s.area, op: s.op, guns: ARMAS[s.op.armas], js: s.js.map(({ id, k, m }) => ({ id, k, m })) });

function nasce(s, j) {
  const a = Math.random() * 6.28, r = 10 + Math.random() * 45;
  Object.assign(j, { x: s.area.x + Math.cos(a) * r, y: null, z: s.area.z + Math.sin(a) * r, f: a, hp: 200, shield: 50, volta: 0, imune: agora() + 2000, flags: 0, act: 0, slot: 0, novo: true });
  todos(s, { k: 'n', id: j.id, x: j.x, y: null, z: j.z, f: j.f });
}
function comeca(s) {
  const [x, z, cidade] = CIDADES[s.op.cidade < 0 ? Math.floor(Math.random() * 9) : s.op.cidade];
  s.area = { x, z, r: RAIO, cidade }; s.jogando = true; s.t = [0, 0]; s.fim = agora() + s.op.tempo * 60000;
  s.js.forEach(j => Object.assign(j, { k: 0, m: 0, pronto: false, dano: {} }));
  lista(s); todos(s, vai(s));
}
function morre(s, v, por, w, c) {
  v.hp = 0; v.shield = 0; v.m++; v.volta = agora() + 4000;
  if (por) { por.k++; s.t[por.time]++; }
  const aj = Object.keys(v.dano).map(Number).filter(id => id !== por?.id);
  v.dano = {};
  todos(s, { k: 'm', id: v.id, por: por ? por.id : v.id, w: por ? w : -1, c, aj });
  todos(s, { k: 'p', ...placar(s) });
  if (por && (s.op.times ? s.t[por.time] : por.k) >= s.op.abates) acaba(s);
}
function acaba(s) {
  const venceu = s.op.times ? (s.t[1] > s.t[0] ? 1 : 0) : [...s.js].sort((a, b) => b.k - a.k || a.m - b.m)[0]?.id;
  s.jogando = false;
  todos(s, { k: 'fim', ...placar(s), venceu });
}
function sai(ws) {
  const s = ws.sala, j = ws.j; if (!s) return;
  ws.sala = null; s.js = s.js.filter(x => x !== j);
  if (!s.js.length) return salas.delete(s.cod);
  if (s.dono === j.id) s.dono = s.js[0].id;
  todos(s, { k: 'foi', id: j.id, nome: j.nome }); lista(s);
}
function entra(ws, s, m) {
  if (s.js.length >= s.op.max) return manda(ws, { k: 'erro', m: 'A sala está cheia.', fora: 1 });
  const azul = s.js.filter(j => j.time === 0).length;
  const j = { ws, id: s.prox++, nome: String(m.nome || 'Jogador').slice(0, 14), hero: num(m.hero,0,6,0) | 0, look: num(m.look,0,10,0) | 0,
    skins: Array.isArray(m.skins) ? m.skins.slice(0, 22).map(Number) : [], arm: [0,3,4], time: azul <= s.js.length - azul ? 0 : 1, k: 0, m: 0, dano: {}, pronto: false, volta: 0, hp: 0 };
  s.js.push(j); ws.sala = s; ws.j = j; lista(s);
  if (s.jogando) manda(ws, vai(s));
}

const wss = new WebSocketServer({ server: web, path: '/ws', maxPayload: 64 * 1024 });
wss.on('connection', ws => {
  manda(ws, OI);
  ws.on('error', () => {});
  ws.on('close', () => sai(ws));
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m) return;
    if (m.k === 'ping') return manda(ws, { k: 'pong', t: m.t, s: agora() });
    if (m.k === 'criar') {
      sai(ws); let cod;
      do cod = Array.from({ length: 5 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.random() * 32 | 0]).join(''); while (salas.has(cod));
      const s = { cod, op: opcoes(m.op), js: [], prox: 1, dono: 1, jogando: false, t: [0, 0] };
      salas.set(cod, s); return entra(ws, s, m);
    }
    if (m.k === 'entrar') {
      const s = salas.get(String(m.cod).toUpperCase());
      if (!s) return manda(ws, { k: 'erro', m: 'Sala não encontrada.' });
      sai(ws); return entra(ws, s, m);
    }
    const s = ws.sala, j = ws.j; if (!s) return;
    const dono = s.dono === j.id;
    if (m.k === 'sair') sai(ws);
    else if (m.k === 'op' && dono && !s.jogando) { s.op = opcoes(m.op); lista(s); }
    else if (m.k === 'time' && !s.jogando) { j.time = m.v ? 1 : 0; lista(s); }
    else if (m.k === 'tira' && dono) {
      const alvo = s.js.find(x => x.id === m.id && x !== j);
      if (alvo) { manda(alvo.ws, { k: 'erro', m: 'Você foi tirado da sala.', fora: 1 }); sai(alvo.ws); }
    }
    else if (m.k === 'comecar' && dono && !s.jogando) comeca(s);
    else if (m.k === 'pronto' && s.jogando) { j.pronto = true; lista(s); nasce(s, j); }
    else if (m.k === 'i' && Array.isArray(m.eu) && j.hp > 0) {
      const [x, y, z, f, flags, act, left, dur, slot] = m.eu;
      // ignora posições antigas, de antes do renascimento
      if (j.novo && Math.hypot(x - j.x, z - j.z) > 5) return;
      j.novo = false; Object.assign(j, { x, y, z, f, flags, act, left, dur, slot });
    }
    else if (m.k === 'tiro' && j.hp > 0 && Array.isArray(m.p)) todos(s, { k: 'f', id: j.id, w: m.w, p: m.p.slice(0, 3), h: [] }, j);
    else if (m.k === 'dano' && s.jogando && j.hp > 0) {
      const v = s.js.find(x => x.id === m.a);
      if (!v || v === j || v.hp <= 0 || agora() < v.imune || (s.op.times && v.time === j.time)) return;
      const d = num(m.d, 0, 250, 0), abs = Math.min(v.shield, d), c = m.c ? 1 : 0;
      v.shield -= abs; v.hp -= d - abs; v.dano[j.id] = 1;
      todos(s, { k: 'h', de: j.id, em: v.id, d: Math.round(d), c });
      if (v.hp <= 0) morre(s, v, j, m.w, c);
    }
  });
});

// ---- 20 fotos por segundo ----
let tique = 0;
setInterval(() => {
  const t = agora(); tique++;
  for (const s of salas.values()) {
    if (!s.jogando) continue;
    if (t >= s.fim) { acaba(s); continue; }
    for (const j of s.js) {
      if (!j.pronto) continue;
      if (j.hp <= 0) { if (t >= j.volta) nasce(s, j); }
      else if (Math.hypot(j.x - s.area.x, j.z - s.area.z) > RAIO) { j.hp -= 0.5; if (j.hp <= 0) morre(s, j, null, -1, 0); }
      if (!s.jogando) break;
    }
    if (!s.jogando) continue;
    const p = s.js.filter(j => j.pronto).map(j => [j.id, j.x, j.y ?? 0, j.z, j.f, (j.flags || 0) | (j.hp <= 0 || j.y === null ? 16 : 0), j.act, j.left, j.dur, j.slot, j.hp, j.shield, 0]);
    for (const j of s.js) if (j.pronto) manda(j.ws, { k: 's', t, g: (s.fim - t) / 1000, p,
      e: [0,0,0,0,0,0,0, Math.max(0, j.hp), j.shield, [0,0,0], [0,0,0], 0, j.hp > 0 ? 0 : Math.max(0.1, (j.volta - t) / 1000), 0, 0], a: -1 });
    if (tique % 20 === 0) todos(s, { k: 'p', ...placar(s) });
  }
}, 50);

web.listen(PORT, '0.0.0.0', () => console.log(`Final Zone no ar: http://localhost:${PORT}`));
