// API de cotação SSW — camada server-side da União Transportes.
// Configure as credenciais exclusivamente nas Environment Variables da Vercel.
// Não enviar domínio, login ou senhas pelo navegador.

const DEFAULT_ENDPOINT = 'https://ssw.inf.br/ws/sswCotacaoCliente/index.php';

const SUPABASE_URL = 'https://rejyergahvzabyerhjhy.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_A5oVTI7f-c-M1260_Mq1oA_Y2s0J6E8';

async function authorizeRequest(req) {
  const authorization = String(req.headers?.authorization || '');
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return false;

  const headers = { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` };
  const userResponse = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers });
  if (!userResponse.ok) return false;
  const user = await userResponse.json();
  if (!user?.id) return false;

  const profileUrl = `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role,active`;
  const profileResponse = await fetch(profileUrl, { headers });
  if (!profileResponse.ok) return false;
  const profiles = await profileResponse.json();
  const profile = Array.isArray(profiles) ? profiles[0] : null;
  return Boolean(profile && profile.active === true && ['user', 'admin'].includes(profile.role));
}

const requiredEnv = [
  'SSW_DOMINIO',
  'SSW_LOGIN',
  'SSW_SENHA',
  'SSW_CNPJ_PAGADOR',
  'SSW_SENHA_PAGADOR'
];

function digits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

function xmlEscape(value) {
  return String(value ?? '').replace(/[<>&'"]/g, char => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;'
  })[char]);
}

function readTag(xml, tag) {
  const safe = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = String(xml || '').match(new RegExp(
    '<(?:[\\w.-]+:)?' + safe + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?' + safe + '\\s*>',
    'i'
  ));
  return match ? decodeXml(match[1].trim()) : '';
}

function decodeXml(value) {
  return String(value || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&').replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

function numeric(value, name, { min = 0, max = Number.MAX_SAFE_INTEGER, decimals = 3 } = {}) {
  const n = Number(String(value ?? '').replace(',', '.'));
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`Campo ${name} inválido.`);
  }
  return Number(n.toFixed(decimals));
}

function buildSoap(fields, env) {
  const values = {
    dominio: env.SSW_DOMINIO,
    login: env.SSW_LOGIN,
    senha: env.SSW_SENHA,
    cnpjPagador: digits(env.SSW_CNPJ_PAGADOR),
    senhaPagador: env.SSW_SENHA_PAGADOR,
    cepOrigem: digits(fields.cepOrigem),
    cepDestino: digits(fields.cepDestino),
    valorNF: fields.valorNF,
    quantidade: fields.quantidade,
    peso: fields.peso,
    volume: fields.volume,
    mercadoria: fields.mercadoria,
    cnpjDestinatario: digits(fields.cnpjDestinatario),
    coletar: fields.coletar,
    entDificil: fields.entDificil,
    destContribuinte: fields.destContribuinte,
    cnpjRemetente: digits(fields.cnpjRemetente)
  };

  const order = [
    'dominio', 'login', 'senha', 'cnpjPagador', 'senhaPagador',
    'cepOrigem', 'cepDestino', 'valorNF', 'quantidade', 'peso',
    'volume', 'mercadoria', 'cnpjDestinatario', 'coletar',
    'entDificil', 'destContribuinte', 'cnpjRemetente'
  ];

  const body = order.map(key => `<${key}>${xmlEscape(values[key])}</${key}>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <cotar xmlns="urn:sswinfbr.sswCotacaoCliente">${body}</cotar>
  </soap:Body>
</soap:Envelope>`;
}

function parseCotacao(rawXml) {
  // O webservice retorna uma string contendo outro XML dentro do SOAP.
  let inner = readTag(rawXml, 'return') || readTag(rawXml, 'cotarReturn') || rawXml;
  inner = decodeXml(inner);

  const get = tag => readTag(inner, tag);
  const erroRaw = get('erro');
  const erro = Number(erroRaw);
  const mensagem = get('mensagem');

  if (erroRaw === '' || !Number.isInteger(erro) || ![-2, -1, 0, 1].includes(erro)) {
    throw new Error('A SSW respondeu em formato inesperado. Não foi possível interpretar a cotação.');
  }

  const fields = [
    'pesoCalculo', 'prazo', 'totalFrete', 'fretePeso', 'freteValor',
    'despacho', 'cat', 'itr', 'gris', 'pedagio', 'tas', 'adiclocal',
    'suframa', 'devcannf', 'reembolso', 'outros', 'coleta', 'entrega',
    'adicFrete', 'trt', 'impostos', 'tabCalculo', 'tar', 'pos', 'tdc',
    'entGeral', 'agenda', 'paletiz', 'separa', 'capataz', 'veicDedic',
    'CO2', 'RDC', 'seguroFluvial', 'redespFluvial', 'dataPrevisao', 'diasUteis'
  ];

  const result = { erro, mensagem };
  for (const field of fields) {
    const value = get(field);
    if (value !== '') {
      result[field] = ['tabCalculo', 'dataPrevisao'].includes(field)
        ? value
        : (Number.isFinite(Number(value)) ? Number(value) : value);
    }
  }

  if (erro < 0) {
    const error = new Error(mensagem || 'A SSW não conseguiu calcular este frete.');
    error.code = erro;
    throw error;
  }

  return result;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  res.setHeader('Cache-Control', 'no-store');
  try {
    if (!(await authorizeRequest(req))) {
      return res.status(401).json({ error: 'Faça login no sistema da União para solicitar uma cotação.', code: 'AUTH_REQUIRED' });
    }
  } catch (authError) {
    console.error('[SSW] Auth validation error:', authError);
    return res.status(503).json({ error: 'Não foi possível validar sua sessão. Entre novamente no sistema.', code: 'AUTH_UNAVAILABLE' });
  }

  const missing = requiredEnv.filter(key => !process.env[key]);
  if (missing.length) {
    return res.status(503).json({
      error: 'Integração SSW ainda não configurada no servidor.',
      code: 'SSW_NOT_CONFIGURED',
      missing: missing.map(key => key.replace(/^SSW_/, ''))
    });
  }

  try {
    const input = req.body && typeof req.body === 'object' ? req.body : {};
    const cepOrigem = digits(input.cepOrigem);
    const cepDestino = digits(input.cepDestino);
    if (!/^\d{8}$/.test(cepOrigem) || !/^\d{8}$/.test(cepDestino)) {
      return res.status(400).json({ error: 'Informe CEP de origem e destino com 8 números.' });
    }

    if (!/^[A-Za-z0-9]{3}$/.test(process.env.SSW_DOMINIO)) {
      return res.status(503).json({ error: 'SSW_DOMINIO precisa conter a sigla de três caracteres da transportadora.', code: 'SSW_CONFIG_INVALID' });
    }
    const cnpjPagador = digits(process.env.SSW_CNPJ_PAGADOR);
    if (!/^\d{14}$/.test(cnpjPagador)) {
      return res.status(503).json({ error: 'SSW_CNPJ_PAGADOR precisa conter 14 números.', code: 'SSW_CONFIG_INVALID' });
    }

    const fields = {
      cepOrigem,
      cepDestino,
      valorNF: numeric(input.valorNF, 'valorNF', { min: 0.01, decimals: 2 }),
      quantidade: numeric(input.quantidade, 'quantidade', { min: 1, max: 100000, decimals: 0 }),
      peso: numeric(input.peso, 'peso', { min: 0.001, max: 1000000, decimals: 3 }),
      volume: numeric(input.volume, 'volume', { min: 0, max: 1000000, decimals: 4 }),
      mercadoria: numeric(process.env.SSW_MERCADORIA || 1, 'SSW_MERCADORIA', { min: 1, max: 999999, decimals: 0 }),
      cnpjDestinatario: digits(input.cnpjDestinatario),
      cnpjRemetente: digits(input.cnpjRemetente),
      coletar: input.coletar === true ? 'S' : 'N',
      entDificil: input.entDificil === true ? 'S' : 'N',
      destContribuinte: input.destContribuinte === true ? 'S' : 'N'
    };

    for (const [field, value] of [['cnpjDestinatario', fields.cnpjDestinatario], ['cnpjRemetente', fields.cnpjRemetente]]) {
      if (value && !/^\d{14}$/.test(value)) {
        return res.status(400).json({ error: `${field} deve conter 14 números.` });
      }
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 18000);
    let response;
    try {
      response = await fetch(process.env.SSW_COTACAO_ENDPOINT || DEFAULT_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          Accept: 'text/xml, application/xml',
          SOAPAction: 'urn:sswinfbr.sswCotacaoCliente#cotar'
        },
        body: buildSoap(fields, process.env),
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeout);
    }

    const raw = await response.text();
    if (!response.ok) {
      console.error('[SSW] HTTP error:', response.status);
      return res.status(502).json({ error: 'O serviço SSW está indisponível no momento.', code: 'SSW_HTTP_ERROR' });
    }

    if (/<(?:\w+:)?Fault\b/i.test(raw)) {
      const fault = readTag(raw, 'faultstring') || readTag(raw, 'Reason') || 'Falha SOAP retornada pela SSW.';
      console.error('[SSW] SOAP fault:', fault);
      return res.status(502).json({ error: 'A SSW recusou a requisição SOAP. Verifique a configuração do serviço.', code: 'SSW_SOAP_FAULT' });
    }

    const cotacao = parseCotacao(raw);
    return res.status(200).json({
      provider: 'SSW',
      status: cotacao.erro === 1 ? 'warning' : 'success',
      cotacao
    });
  } catch (error) {
    if (error.name === 'AbortError') {
      return res.status(504).json({ error: 'A SSW demorou para responder. Tente novamente.', code: 'SSW_TIMEOUT' });
    }
    if (Number.isInteger(error.code) && error.code < 0) {
      return res.status(422).json({ error: error.message, code: 'SSW_CALCULATION_ERROR', sswCode: error.code });
    }
    console.error('[SSW] Cotação error:', error);
    return res.status(400).json({ error: error.message || 'Não foi possível processar a cotação.' });
  }
}
