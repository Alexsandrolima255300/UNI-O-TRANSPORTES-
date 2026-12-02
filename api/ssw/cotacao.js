// API server-side da cotação SSW — União Transportes.
// Credenciais exclusivamente nas Environment Variables da Vercel.
// Documentação: https://ssw.inf.br/ws/sswCotacao/index.php?wsdl

const DEFAULT_ENDPOINT = 'https://ssw.inf.br/ws/sswCotacao/index.php';
const SUPABASE_URL = 'https://rejyergahvzabyerhjhy.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_A5oVTI7f-c-M1260_Mq1oA_Y2s0J6E8';

async function authorizeRequest(req) {
  const token = String(req.headers?.authorization || '').match(/^Bearer\\s+(.+)$/i)?.[1];
  if (!token) return false;
  const headers = { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` };
  const userResponse = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers });
  if (!userResponse.ok) return false;
  const user = await userResponse.json();
  if (!user?.id) return false;
  const profileResponse = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role,active`, { headers });
  if (!profileResponse.ok) return false;
  const rows = await profileResponse.json();
  const profile = Array.isArray(rows) ? rows[0] : null;
  return Boolean(profile && profile.active === true && ['user', 'admin'].includes(profile.role));
}

const digits = value => String(value ?? '').replace(/\\D/g, '');
const xmlEscape = value => String(value ?? '').replace(/[<>&'"]/g, c => ({
  '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;'
})[c]);

function decodeXml(value) {
  return String(value ?? '')
    .replace(/<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

function readTag(xml, tag) {
  const safe = tag.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&');
  const match = String(xml ?? '').match(new RegExp(
    '<(?:[\\w.-]+:)?' + safe + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?' + safe + '\\s*>', 'i'
  ));
  return match ? decodeXml(match[1].trim()) : '';
}

function parseSoapReturn(raw, method) {
  let inner = readTag(raw, 'return') || readTag(raw, method + 'Return');
  if (!inner) inner = raw;
  inner = decodeXml(inner).trim();
  return inner;
}

function config() {
  const required = ['SSW_DOMINIO', 'SSW_LOGIN', 'SSW_SENHA', 'SSW_CNPJ_PAGADOR'];
  const missing = required.filter(key => !process.env[key]);
  if (missing.length) {
    const error = new Error('Integração SSW não configurada no servidor.');
    error.status = 503; error.code = 'SSW_NOT_CONFIGURED';
    error.missing = missing.map(key => key.replace(/^SSW_/, ''));
    throw error;
  }
  if (!/^[A-Za-z0-9]{3}$/.test(process.env.SSW_DOMINIO)) {
    const error = new Error('SSW_DOMINIO deve ter exatamente três caracteres.');
    error.status = 503; error.code = 'SSW_CONFIG_INVALID'; throw error;
  }
  const cnpjPagador = digits(process.env.SSW_CNPJ_PAGADOR);
  if (!/^\\d{14}$/.test(cnpjPagador)) {
    const error = new Error('SSW_CNPJ_PAGADOR deve conter 14 dígitos.');
    error.status = 503; error.code = 'SSW_CONFIG_INVALID'; throw error;
  }
  return {
    dominio: process.env.SSW_DOMINIO,
    login: process.env.SSW_LOGIN,
    senha: process.env.SSW_SENHA,
    cnpjPagador
  };
}

function soapEnvelope(method, fields) {
  // A operação e os parâmetros seguem a assinatura publicada no WSDL da SSW.
  const params = Object.entries(fields).filter(([, value]) => value !== undefined && value !== null && value !== '');
  const inner = params.map(([key, value]) => `<${key}>${xmlEscape(value)}</${key}>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body><${method} xmlns="urn:sswinfbr.sswCotacao">${inner}</${method}></soap:Body>
</soap:Envelope>`;
}

async function callSsw(method, params) {
  const endpoint = process.env.SSW_COTACAO_ENDPOINT || DEFAULT_ENDPOINT;
  const fields = { ...config(), ...params };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        Accept: 'text/xml, application/xml',
        SOAPAction: `urn:sswinfbr.sswCotacao#${method}`
      },
      body: soapEnvelope(method, fields),
      signal: controller.signal
    });
  } finally {
    clearTimeout(timeout);
  }
  const raw = await response.text();
  if (!response.ok) {
    const error = new Error('O serviço SSW retornou uma resposta HTTP inválida.');
    error.status = 502; error.code = 'SSW_HTTP_ERROR'; throw error;
  }
  if (/<(?:\\w+:)?Fault\\b/i.test(raw)) {
    const fault = readTag(raw, 'faultstring') || readTag(raw, 'Text') || 'Falha SOAP.';
    const error = new Error(fault);
    error.status = 502; error.code = 'SSW_SOAP_FAULT'; throw error;
  }
  return parseSoapReturn(raw, method);
}

function numberField(value, name, { min = 0, decimals = 3, optional = false } = {}) {
  if ((value === undefined || value === null || value === '') && optional) return undefined;
  const number = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(number) || number < min) throw new Error(`Campo ${name} inválido.`);
  return Number(number.toFixed(decimals));
}

function parseCotacao(xml) {
  const erroRaw = readTag(xml, 'erro');
  const erro = Number(erroRaw);
  const mensagem = readTag(xml, 'mensagem');
  if (erroRaw === '' || !Number.isInteger(erro) || ![-2, -1, 0, 1].includes(erro)) {
    const error = new Error('A SSW retornou um XML de cotação que não foi reconhecido.');
    error.status = 502; error.code = 'SSW_INVALID_RESPONSE'; throw error;
  }
  const fields = [
    'pesoCalculo','prazo','totalFrete','fretePeso','freteValor','despacho','cat','itr','gris',
    'pedagio','tas','adiclocal','suframa','devcannf','reembolso','outros','coleta','entrega',
    'adicFrete','trt','impostos','tabCalculo','tar','pos','tdc','entGeral','agenda','paletiz',
    'separa','capataz','veicDedic','CO2','RDC','seguroFluvial','redespFluvial','dataPrevisao','diasUteis'
  ];
  const cotacao = { erro, mensagem };
  for (const field of fields) {
    const value = readTag(xml, field);
    if (value !== '') cotacao[field] = ['tabCalculo','dataPrevisao'].includes(field)
      ? value : (Number.isFinite(Number(value)) ? Number(value) : value);
  }
  if (erro < 0) {
    const error = new Error(mensagem || 'A SSW não conseguiu calcular o frete.');
    error.status = 422; error.code = 'SSW_CALCULATION_ERROR'; error.sswCode = erro; throw error;
  }
  return cotacao;
}

function parseMercadorias(xml) {
  const items = [...String(xml).matchAll(/<(?:\\w+:)?mercadoria(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:\\w+:)?mercadoria>/gi)];
  return items.map(match => ({
    codigo: Number(readTag(match[1], 'codigo')),
    descricao: readTag(match[1], 'descricao')
  })).filter(item => Number.isInteger(item.codigo) && item.descricao);
}

function responseError(res, error) {
  const status = error.status || 400;
  return res.status(status).json({
    error: error.message || 'Não foi possível concluir a operação SSW.',
    code: error.code || 'SSW_REQUEST_ERROR',
    ...(error.sswCode !== undefined ? { sswCode: error.sswCode } : {}),
    ...(error.missing ? { missing: error.missing } : {})
  });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  try {
    if (!(await authorizeRequest(req))) {
      return res.status(401).json({ error: 'Faça login no sistema União Transportes.', code: 'AUTH_REQUIRED' });
    }
  } catch (error) {
    console.error('[SSW] Falha ao validar sessão:', error);
    return res.status(503).json({ error: 'Não foi possível validar sua sessão.', code: 'AUTH_UNAVAILABLE' });
  }

  try {
    const input = req.body && typeof req.body === 'object' ? req.body : {};
    const action = input.action || 'cotar';
    if (action === 'mercadorias') {
      const xml = await callSsw('getMercadoria', {});
      return res.status(200).json({ provider: 'SSW', mercadorias: parseMercadorias(xml), xml });
    }
    if (action !== 'cotar') return res.status(400).json({ error: 'Ação inválida. Use cotar ou mercadorias.' });

    const cepOrigem = digits(input.cepOrigem || process.env.SSW_CEP_ORIGEM);
    const cepDestino = digits(input.cepDestino);
    if (!/^\\d{8}$/.test(cepOrigem) || !/^\\d{8}$/.test(cepDestino)) {
      return res.status(400).json({ error: 'Informe CEP de origem e destino com 8 dígitos. Configure SSW_CEP_ORIGEM para a origem fixa.' });
    }

    const peso = numberField(input.peso, 'peso', { min: 0, decimals: 3, optional: true }) ?? 0;
    const volume = numberField(input.volume, 'volume', { min: 0, decimals: 4, optional: true }) ?? 0;
    if (peso <= 0 && volume <= 0) return res.status(400).json({ error: 'Informe peso ou volume. Os dois não podem ser zero.' });

    const quantidade = numberField(input.quantidade ?? 1, 'quantidade', { min: 1, decimals: 0 });
    const valorNF = numberField(input.valorNF, 'valorNF', { min: 0.01, decimals: 2 });
    const optionalCnpj = (value, name) => {
      const result = digits(value);
      if (result && !/^\\d{14}$/.test(result)) throw new Error(`${name} deve conter 14 dígitos.`);
      return result || undefined;
    };
    const yesNo = value => value === true || String(value).toUpperCase() === 'S' ? 'S' : 'N';
    const fields = {
      cepOrigem, cepDestino, valorNF, quantidade, peso, volume,
      mercadoria: numberField(input.mercadoria ?? process.env.SSW_MERCADORIA ?? 1, 'mercadoria', { min: 1, decimals: 0 }),
      cnpjDestinatario: optionalCnpj(input.cnpjDestinatario, 'cnpjDestinatario'),
      coletar: yesNo(input.coletar),
      entDificil: yesNo(input.entDificil),
      destContribuinte: yesNo(input.destContribuinte),
      qtdePares: numberField(input.qtdePares, 'qtdePares', { min: 0, decimals: 0, optional: true }),
      altura: numberField(input.altura, 'altura', { min: 0, decimals: 3, optional: true }),
      largura: numberField(input.largura, 'largura', { min: 0, decimals: 3, optional: true }),
      comprimento: numberField(input.comprimento, 'comprimento', { min: 0, decimals: 3, optional: true }),
      fatorMultiplicador: numberField(input.fatorMultiplicador, 'fatorMultiplicador', { min: 1, decimals: 0, optional: true }),
      cnpjRemetente: optionalCnpj(input.cnpjRemetente, 'cnpjRemetente')
    };
    const xml = await callSsw('cotar', fields);
    const cotacao = parseCotacao(xml);
    return res.status(200).json({
      provider: 'SSW',
      status: cotacao.erro === 1 ? 'warning' : 'success',
      cotacao
    });
  } catch (error) {
    if (error.name === 'AbortError') {
      return res.status(504).json({ error: 'A SSW demorou para responder. Tente novamente.', code: 'SSW_TIMEOUT' });
    }
    console.error('[SSW] Erro na requisição:', error);
    return responseError(res, error);
  }
}
