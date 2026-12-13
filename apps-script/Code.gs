/**
 * Viagem a Bariloche — banco de dados do site numa planilha Google.
 *
 * Como usar (resumo; o passo a passo está no LEIAME):
 * 1. Planilha > Extensões > Apps Script. Apague o que houver e cole este arquivo.
 * 2. Rode a função "setup" uma vez e autorize.
 * Coleções novas do site são aceitas sozinhas (abas x_...), então este código
 * não precisa mais ser trocado quando o site ganhar seções novas.
 * 3. Implantar > Nova implantação > App da Web. Executar como: Eu.
 *    Quem pode acessar: Qualquer pessoa. Copie o endereço que termina em /exec.
 * 4. Caixa do Claude (opcional): Configurações do projeto (engrenagem) >
 *    Propriedades do script > Adicionar propriedade, nome ANTHROPIC_API_KEY.
 *
 * Não é um sistema de segurança: quem tem o link do site pode ler e escrever.
 * A chave da API fica só aqui, nas Propriedades do script, nunca no site.
 */

// ---------- Ajustes ----------
var LIMITE_DIARIO_PADRAO = 60;         // perguntas ao Claude por dia (todo o grupo)
var MODELO = 'claude-opus-5-5';
var CHAT_NO_SITE = 300;                // mensagens mais recentes enviadas ao site
var MAX_JSON = 6000;                   // tamanho máximo de cada registro

// coleção do site -> aba da planilha
var ABAS = {
  chat: 'chat', plans: 'roteiro', votes: 'votos', ticks: 'checklist',
  rotation: 'turnos', config: 'config', people: 'pessoas'
};
var CABECALHO = ['id', 'dados', 'resumo', 'pessoa_id', 'atualizado_em'];
var CONFIG_IDS = { drivers: 1, schedule: 1, scenario: 1 };
var RE_ID = /^[A-Za-z0-9_-]{1,64}$/;
var RE_PID = /^[a-z0-9]{8,40}$/;
// Coleções novas que o site criar no futuro (ex.: agenda, volta) entram sozinhas,
// em abas "x_<nome>", sem precisar mexer neste código de novo.
var RE_COL = /^[a-z][a-z0-9]{2,15}$/;
var MAX_EXTRAS = 15;      // no máximo 15 abas extras
var MAX_LINHAS = 500;     // no máximo 500 registros por aba extra
var MAX_CONFIG = 40;      // no máximo 40 registros na aba config

function setup() {
  var ss = planilha_();
  Object.keys(ABAS).forEach(function (c) { aba_(ss, c); });
  // força a autorização de chamadas externas (caixa do Claude)
  try { UrlFetchApp.getRequest('https://api.anthropic.com/v1/messages'); } catch (e) {}
  return 'Abas prontas: ' + Object.keys(ABAS).map(function (c) { return ABAS[c]; }).join(', ');
}

// ---------- Leitura ----------
function doGet(e) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('all');
  if (hit) return json_(JSON.parse(hit));
  var ss = planilha_();
  var data = {};
  Object.keys(ABAS).forEach(function (c) {
    var linhas = ler_(ss, c), obj = {};
    if (c === 'chat') {
      linhas.sort(function (a, b) { return (+(b.d.at) || 0) - (+(a.d.at) || 0); });
      linhas = linhas.slice(0, CHAT_NO_SITE);
    }
    linhas.forEach(function (r) { obj[r.id] = r.d; });
    data[c] = obj;
  });
  ss.getSheets().forEach(function (sh) {
    var nome = sh.getName();
    if (nome.indexOf('x_') !== 0 || !RE_COL.test(nome.slice(2))) return;
    var obj = {};
    ler_(ss, nome.slice(2)).forEach(function (r) { obj[r.id] = r.d; });
    data[nome.slice(2)] = obj;
  });
  var out = { ok: true, ai: !!chave_(), data: data };
  try { cache.put('all', JSON.stringify(out), 5); } catch (err) {}
  return json_(out);
}

// ---------- Escrita ----------
function doPost(e) {
  var req;
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json_({ error: 'bad_request' }); }
  var pid = String(req.pid || '');
  if (!RE_PID.test(pid)) return json_({ error: 'bad_request', message: 'pessoa' });
  if (!limite_(pid)) return json_({ error: 'busy' });

  if (req.a === 'ai') return json_(perguntar_(req));

  var c = String(req.c || ''), id = String(req.id || '');
  var extra = !ABAS.hasOwnProperty(c);
  if (!RE_ID.test(id) || (extra && (!RE_COL.test(c) || c === 'conversas'))) return json_({ error: 'invalid_argument' });
  if ((c === 'votes' || c === 'ticks' || c === 'people') && id !== pid) return json_({ error: 'invalid_argument' });

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return json_({ error: 'busy' });
  try {
    var ss = planilha_();
    if (extra && !ss.getSheetByName('x_' + c)) {
      var n = ss.getSheets().filter(function (x) { return x.getName().indexOf('x_') === 0; }).length;
      if (n >= MAX_EXTRAS || req.a !== 'set') return json_({ error: 'invalid_argument', message: 'abas demais' });
    }
    var sh = aba_(ss, c);
    var linha = acharLinha_(sh, id);
    var atual = linha ? lerLinha_(sh, linha) : null;

    if (req.a === 'del') {
      if (!linha) return json_({ ok: true });
      if (c === 'chat' && atual && atual.by !== pid) return json_({ error: 'invalid_argument' });
      if (c === 'votes' || c === 'ticks' || c === 'people' || c === 'rotation') return json_({ error: 'invalid_argument' });
      if (c === 'config' && CONFIG_IDS[id]) return json_({ error: 'invalid_argument' });
      sh.deleteRow(linha);
      CacheService.getScriptCache().remove('all');
      return json_({ ok: true });
    }
    if (req.a !== 'set') return json_({ error: 'bad_request' });

    if (!linha && (extra || c === 'config') && sh.getLastRow() > (extra ? MAX_LINHAS : MAX_CONFIG)) return json_({ error: 'invalid_argument', message: 'registros demais' });
    var d = extra ? generico_(req.d, pid, atual) : limpar_(c, req.d, pid, atual, id);
    if (!d) return json_({ error: 'invalid_argument' });
    var txt = JSON.stringify(d);
    if (txt.length > MAX_JSON) return json_({ error: 'invalid_argument', message: 'grande demais' });
    var valores = [[id, txt, seguro_(resumo_(c, d)), pid, new Date()]];
    if (linha) sh.getRange(linha, 1, 1, 5).setValues(valores);
    else sh.appendRow(valores[0]);
    CacheService.getScriptCache().remove('all');
    return json_({ ok: true });
  } finally {
    lock.releaseLock();
  }
}

// valida e normaliza cada tipo de registro
function limpar_(c, d, pid, atual, id) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  var s = function (v, n) { return String(v == null ? '' : v).slice(0, n); };
  var agora = Date.now();
  if (c === 'chat') {
    if (atual && atual.by !== pid) return null;
    var t = s(d.text, 4000).trim();
    if (!t) return null;
    var m = { by: pid, text: t, at: +d.at || agora };
    if (d.ai) m.ai = true;
    return m;
  }
  if (c === 'plans') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d.day || ''))) return null;
    var titulo = s(d.title, 120).trim();
    if (!titulo) return null;
    return { day: String(d.day), title: titulo, note: s(d.note, 400), by: atual ? (atual.by || pid) : pid, at: +d.at || agora };
  }
  if (c === 'votes') {
    var v = {}, src = d.v || {};
    Object.keys(src).slice(0, 200).forEach(function (k) {
      if (RE_ID.test(k) && (src[k] === 1 || src[k] === -1)) v[k] = src[k];
    });
    return { v: v };
  }
  if (c === 'ticks') {
    var it = {}, items = d.items || {};
    Object.keys(items).slice(0, 200).forEach(function (k) { if (RE_ID.test(k) && items[k] === true) it[k] = true; });
    return { items: it };
  }
  if (c === 'rotation') {
    var sh = Array.isArray(d.shifts) ? d.shifts.slice(0, 40) : [];
    return { shifts: sh.map(function (x) { var l = x && x.d; return { d: /^[ABCD]$/.test(l) ? l : '' }; }) };
  }
  if (c === 'people') {
    var n = s(d.name, 30).trim();
    return n ? { name: n } : null;
  }
  if (c === 'config') {
    if (id === 'schedule') {
      var dep = {}, src2 = (d.dep && typeof d.dep === 'object') ? d.dep : {};
      Object.keys(src2).slice(0, 20).forEach(function (k) {
        if (RE_ID.test(k) && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(src2[k]))) dep[k] = String(src2[k]);
      });
      var stop = {}, src3 = (d.stop && typeof d.stop === 'object') ? d.stop : {};
      Object.keys(src3).slice(0, 20).forEach(function (k) {
        var v = Math.round(Number(src3[k]));
        if (RE_ID.test(k) && isFinite(v) && v !== 0 && Math.abs(v) <= 600) stop[k] = v;
      });
      return { dep: dep, stop: stop };
    }
    if (id === 'scenario') return /^[abc]$/.test(String(d.id)) ? { id: String(d.id) } : null;
    if (id === 'drivers') {
      var drv = {};
      ['A', 'B', 'C', 'D'].forEach(function (k) { drv[k] = s(d[k], 30); });
      return drv;
    }
    return generico_(d, pid, atual);
  }
  return null;
}

function resumo_(c, d) {
  if (c === 'chat') return (d.ai ? '[Claude] ' : '') + d.text.slice(0, 200);
  if (c === 'plans') return d.day + ' · ' + d.title;
  if (c === 'votes') return Object.keys(d.v).map(function (k) { return k + (d.v[k] > 0 ? ' +1' : ' -1'); }).join(', ');
  if (c === 'ticks') return Object.keys(d.items).join(', ');
  if (c === 'rotation') return d.shifts.map(function (x) { return x.d || '-'; }).join('');
  if (c === 'people') return d.name;
  return JSON.stringify(d).slice(0, 200);
}

// ---------- Caixa do Claude ----------
function chave_() {
  return PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY') || '';
}

function perguntar_(req) {
  var key = chave_();
  if (!key) return { error: 'off' };
  var props = PropertiesService.getScriptProperties();
  var limite = parseInt(props.getProperty('LIMITE_DIARIO') || '', 10) || LIMITE_DIARIO_PADRAO;
  var hoje = Utilities.formatDate(new Date(), 'America/Sao_Paulo', 'yyyy-MM-dd');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { error: 'busy' };
  var usados;
  try {
    usados = parseInt(props.getProperty('uso_' + hoje) || '0', 10);
    if (usados >= limite) return { error: 'rate_limited' };
    props.setProperty('uso_' + hoje, String(usados + 1));
  } finally { lock.releaseLock(); }

  var prompt = String(req.prompt || '').slice(0, 24000).trim();
  if (!prompt) return { error: 'bad_request' };

  var sistema = 'Você ajuda um grupo de amigos brasileiros a planejar uma viagem de carro de São Leopoldo (RS) a Bariloche, ' +
    'de 26/12/2026 a 04/01/2027. Responda em português do Brasil, curto e prático, com horários no formato 24h (ex.: 18:30). ' +
    'Diga quando não tiver certeza de um horário, preço ou se um lugar abre no feriado.';
  var local = props.getProperty('HOSPEDAGEM');
  if (local) sistema += ' A casa alugada fica em: ' + String(local).slice(0, 300) + '. Não repita esse endereço nas respostas.';

  var body = {
    model: MODELO,
    max_tokens: 2000,
    output_config: { effort: 'low' },
    fallbacks: 'default',
    system: sistema,
    messages: [{ role: 'user', content: prompt }]
  };
  var resp;
  try {
    resp = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'x-api-key': key,
        'anthropic-version': '2026-10-21',
        'anthropic-beta': 'server-side-fallback-2026-07-01'
      },
      payload: JSON.stringify(body),
      muteHttpExceptions: true
    });
  } catch (err) {
    return { error: 'unavailable' };
  }
  var code = resp.getResponseCode();
  var j = {};
  try { j = JSON.parse(resp.getContentText()); } catch (err) {}
  if (code === 429) return { error: 'rate_limited' };
  if (code === 401 || code === 403) return { error: 'unavailable', message: 'Chave da API recusada' };
  if (code !== 200) return { error: 'unavailable', message: (j.error && j.error.message) || ('HTTP ' + code) };
  if (j.stop_reason === 'refusal') return { ok: true, text: 'Não consigo ajudar com esse pedido. Tente perguntar de outro jeito.' };
  var texto = (j.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('\n').trim();
  registrar_(req, texto);
  return { ok: true, text: texto || 'Não veio resposta. Tente de novo.', restantes: Math.max(0, limite - usados - 1) };
}

// ---------- Utilidades ----------
function aba_(ss, c) {
  var nome = ABAS[c] || ('x_' + c);
  var sh = ss.getSheetByName(nome);
  if (!sh) {
    sh = ss.insertSheet(nome);
    sh.getRange(1, 1, 1, 5).setValues([CABECALHO]).setFontWeight('bold');
    sh.getRange('A:D').setNumberFormat('@');   // texto puro, sem fórmulas
    sh.setFrozenRows(1);
  }
  return sh;
}

function ler_(ss, c) {
  var sh = ss.getSheetByName(ABAS[c] || ('x_' + c));
  if (!sh || sh.getLastRow() < 2) return [];
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
  var out = [];
  vals.forEach(function (r) {
    var id = String(r[0] || '');
    if (!RE_ID.test(id)) return;
    try { out.push({ id: id, d: JSON.parse(String(r[1] || '{}')) }); } catch (err) {}
  });
  return out;
}

function acharLinha_(sh, id) {
  var n = sh.getLastRow();
  if (n < 2) return 0;
  var ids = sh.getRange(2, 1, n - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === id) return i + 2;
  return 0;
}

function lerLinha_(sh, linha) {
  try { return JSON.parse(String(sh.getRange(linha, 2).getValue() || '{}')); } catch (err) { return {}; }
}

// impede que um texto vire fórmula na planilha
function seguro_(t) {
  t = String(t || '');
  return /^[=+\-@\t\r]/.test(t) ? "'" + t : t;
}

// até 30 gravações por minuto por pessoa e 150 por minuto no total
function limite_(pid) {
  var cache = CacheService.getScriptCache();
  var min = Math.floor(Date.now() / 60000);
  var k1 = 'p_' + pid + '_' + min, k2 = 'g_' + min;
  var a = parseInt(cache.get(k1) || '0', 10) + 1, b = parseInt(cache.get(k2) || '0', 10) + 1;
  cache.put(k1, String(a), 120); cache.put(k2, String(b), 120);
  return a <= 30 && b <= 150;
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// Usa a planilha "Viagem Bariloche - dados do site", mesmo se o script for avulso.
function planilha_() {
  return SpreadsheetApp.getActiveSpreadsheet() ||
    SpreadsheetApp.openById('1Vq62-6JQ5Pmicm0-dMdbOyqzErnMSJssqkv8pQHV-70');
}

// Guarda cada pergunta à caixa do Claude na aba "conversas" (quando, quem, onde, pergunta, resposta).
function registrar_(req, texto) {
  try {
    var q = String(req.q || '').slice(0, 2000).trim();
    if (!q) return;
    var ss = planilha_();
    var sh = ss.getSheetByName('conversas');
    if (!sh) {
      sh = ss.insertSheet('conversas');
      sh.getRange(1, 1, 1, 5).setValues([['quando', 'quem', 'onde', 'pergunta', 'resposta']]).setFontWeight('bold');
      sh.getRange('A:E').setNumberFormat('@');
      sh.setFrozenRows(1);
    }
    var quando = Utilities.formatDate(new Date(), 'America/Sao_Paulo', 'yyyy-MM-dd HH:mm');
    var quem = String(req.nome || '').slice(0, 30).trim() || 'sem nome';
    var onde = String(req.onde || '').slice(0, 20);
    sh.appendRow([quando, seguro_(quem), seguro_(onde), seguro_(q), seguro_(String(texto || '').slice(0, 4000))]);
  } catch (err) {}
}

// Registro genérico para coleções novas: só objetos, textos curtos, sem fórmulas, com autor e data.
function generico_(d, pid, atual) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  var o = limparValor_(d, 0);
  if (!o || typeof o !== 'object') return null;
  o.by = atual && atual.by ? String(atual.by) : pid;
  o.at = Date.now();
  return o;
}
function limparValor_(v, prof) {
  if (prof > 4) return null;
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  if (typeof v === 'string') return v.slice(0, 2000);
  if (Array.isArray(v)) return v.slice(0, 100).map(function (x) { return limparValor_(x, prof + 1); });
  if (typeof v === 'object') {
    var o = {};
    Object.keys(v).slice(0, 60).forEach(function (k) {
      if (/^[A-Za-z0-9_-]{1,40}$/.test(k) && k !== 'by' && k !== 'at') o[k] = limparValor_(v[k], prof + 1);
    });
    return o;
  }
  return null;
}
